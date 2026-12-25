/**
 * The business's own figures: saved, checked, and worked out from the standard ones for any period.
 * A figure shows only to somebody who may see every figure it uses, so it never reveals more than they could add up themselves;
 * and since standard figures follow the features that are on, so do these.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../../../common/audit/audit.service';
import { AuthUser } from '../../../common/decorators/current-user.decorator';
import { AnalyticsService, Context } from '../analytics.service';
import { MeasureKey, MEASURES, maySee } from '../measures';
import { AccessMap } from '../rights';
import { CustomFigure } from './custom-figure.entity';
import { CustomFigureDto, UpdateCustomFigureDto } from './custom-figures.dto';
import { evaluate, FormulaError, parse, refs } from './formula';

const MAX_FIGURES = 50;
const isMeasure = (k: string): k is MeasureKey => k in MEASURES;

@Injectable()
export class CustomFiguresService {
  constructor(
    @InjectRepository(CustomFigure) private readonly repo: Repository<CustomFigure>,
    private readonly analytics: AnalyticsService,
    private readonly audit: AuditService,
  ) {}

  /** Every figure the business made, each saying whether this person can see it. */
  async list(tenantId: string, access: AccessMap) {
    const all = await this.repo.find({ where: { tenantId }, order: { name: 'ASC' } });
    return all.map((f) => ({ ...f, uses: refs(parse(f.formula, () => true)), visible: this.visible(f, access) }));
  }

  /** The figures this person may see, worked out now, before, and per day/week/month. */
  async values(access: AccessMap, c: Context) {
    const figures = (await this.repo.find({ where: { tenantId: c.tenantId }, order: { name: 'ASC' } })).filter((f) => this.visible(f, access));
    if (!figures.length) return { figures: [], now: {}, before: {}, rows: [], was: [] };
    const trees = new Map(figures.map((f) => [f.id, parse(f.formula, () => true)]));
    const needed = [...new Set(figures.flatMap((f) => refs(trees.get(f.id)!)))].filter(isMeasure);
    const base = await this.analytics.figures(access, c, needed);
    const work = (v: Partial<Record<string, number>>) => Object.fromEntries(figures.map((f) => [f.id, evaluate(trees.get(f.id)!, v)]));
    const per = (rows: { date: string }[]) => rows.map((r) => ({ date: r.date, ...work(r as unknown as Record<string, number>) }));
    return {
      figures: figures.map(({ id, name, about, formula, kind, good }) => ({ id, name, about, formula, kind, good })),
      now: work(base.now as Record<string, number>), before: work(base.before as Record<string, number>), rows: per(base.rows), was: per(base.was),
    };
  }

  /** One figure now and before, or null when this person may not see it (or it is gone). */
  async one(id: string, access: AccessMap, c: Context): Promise<{ name: string; kind: string; now: number | null; before: number | null } | null> {
    const f = await this.repo.findOne({ where: { id, tenantId: c.tenantId } });
    if (!f || !this.visible(f, access)) return null;
    const tree = parse(f.formula, () => true);
    const base = await this.analytics.figures(access, c, refs(tree).filter(isMeasure));
    return { name: f.name, kind: f.kind, now: evaluate(tree, base.now as Record<string, number>), before: evaluate(tree, base.before as Record<string, number>) };
  }

  async create(user: AuthUser, dto: CustomFigureDto, access: AccessMap) {
    this.check(dto.formula, access);
    if ((await this.repo.count({ where: { tenantId: user.tenantId } })) >= MAX_FIGURES) throw new BadRequestException({ code: 'TOO_MANY_FIGURES', message: `A business can have at most ${MAX_FIGURES} figures of its own.` });
    await this.unique(user.tenantId, dto.name);
    const f = await this.repo.save(this.repo.create({ tenantId: user.tenantId, name: dto.name, formula: dto.formula.trim(), kind: dto.kind ?? 'number', good: dto.good ?? 'up', about: dto.about ?? '', createdBy: user.userId }));
    await this.record(user, 'custom_figure.created', f.id, { name: f.name, formula: f.formula });
    return f;
  }

  async update(user: AuthUser, id: string, dto: UpdateCustomFigureDto, access: AccessMap) {
    const f = await this.get(user.tenantId, id);
    if (!this.visible(f, access)) throw this.notFound();
    if (dto.formula !== undefined) this.check(dto.formula, access);
    if (dto.name !== undefined && dto.name.toLowerCase() !== f.name.toLowerCase()) await this.unique(user.tenantId, dto.name);
    const was = { name: f.name, formula: f.formula };
    Object.assign(f, Object.fromEntries(Object.entries({ ...dto, formula: dto.formula?.trim() }).filter(([, v]) => v !== undefined)));
    await this.repo.save(f);
    await this.record(user, 'custom_figure.updated', f.id, { was, now: { name: f.name, formula: f.formula } });
    return f;
  }

  async remove(user: AuthUser, id: string, access: AccessMap) {
    const f = await this.get(user.tenantId, id);
    if (!this.visible(f, access)) throw this.notFound();
    await this.repo.delete(f.id);
    await this.record(user, 'custom_figure.removed', f.id, { name: f.name, formula: f.formula });
  }

  /** Try a formula before saving it, over the period asked. */
  async preview(formula: string, access: AccessMap, c: Context) {
    const tree = this.check(formula, access);
    const base = await this.analytics.figures(access, c, refs(tree).filter(isMeasure));
    return { now: evaluate(tree, base.now as Record<string, number>), before: evaluate(tree, base.before as Record<string, number>) };
  }

  private visible(f: CustomFigure, access: AccessMap) {
    try {
      return refs(parse(f.formula, isMeasure)).every((k) => isMeasure(k) && maySee(access, k));
    } catch {
      return false;
    }
  }

  /** Only figures this person may see, so nobody builds one out of what's hidden from them. */
  private check(formula: string, access: AccessMap) {
    try {
      const tree = parse(formula, isMeasure);
      const hidden = refs(tree).find((k) => !maySee(access, k as MeasureKey));
      if (hidden) throw new FormulaError(`You can't use "${hidden}": it is hidden from you, or its feature is switched off.`);
      return tree;
    } catch (e) {
      if (e instanceof FormulaError) throw new BadRequestException({ code: 'FORMULA_INVALID', message: e.message });
      throw e;
    }
  }

  private async unique(tenantId: string, name: string) {
    const clash = await this.repo.createQueryBuilder('f').where('f.tenant_id = :tenantId AND lower(f.name) = lower(:name)', { tenantId, name }).getExists();
    if (clash) throw new ConflictException({ code: 'FIGURE_NAME_TAKEN', message: `There is already a figure called "${name}".` });
  }

  private async get(tenantId: string, id: string) {
    const f = await this.repo.findOne({ where: { id, tenantId } });
    if (!f) throw this.notFound();
    return f;
  }

  private notFound() {
    return new NotFoundException({ code: 'FIGURE_NOT_FOUND', message: 'That figure was not found.' });
  }

  private record(user: AuthUser, action: string, id: string, details: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'custom_figure', entityId: id, details });
  }
}
