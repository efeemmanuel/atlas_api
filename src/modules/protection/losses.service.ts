/**
 * LossesService: with "Report first" on, nobody takes damaged or missing goods out of stock (or adds goods they "found") alone.
 *
 *   report    whoever noticed it. What would go out is held at once, so it can't be sold or sent meanwhile
 *   confirm   (rule) a second person at the branch looks. If they don't agree it still goes on, marked, so nobody can bury a report by staying away from it
 *   decide    somebody who neither reported nor confirmed it; (rule) from outside the branch. Only this changes stock
 *
 * Two edges: when nobody else at the branch could confirm, it goes straight on, marked. An owner may decide about their own report only when no one else could.
 * The owners hear about every loss that is approved, and about every report the second person didn't agree with.
 */
import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { Holder, holdersOf, outsidersOf, ownersOf } from '../access/holders';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { AdjustmentType } from '../inventory/entities/documents.entity';
import { qty } from '../inventory/inventory.errors';
import { round3, StockService } from '../inventory/stock.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { ConfirmLossDto, DecideLossDto, ListLossesQuery, ReportLossDto } from './protection.dto';
import { LossPhoto, LossReport, LossReportLine } from './protection.entity';
import { LossErrors } from './protection.errors';

const href = (id: string) => `/losses/${id}`;
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const covers = (s: BranchScope | undefined, branchId: string) => s === 'all' || !!s?.includes(branchId);
const NOUN: Record<string, string> = { damage: 'Damaged goods', loss: 'Missing goods', found: 'Goods found', count: 'A count that differs' };

/** What the file really is, whatever its name says. */
function imageType(b: Buffer): string | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

interface You { confirm: boolean; decide: boolean; cancel: boolean; /** Decides about their own report, as nobody else could. */ alone: boolean; see: boolean }

@Injectable()
export class LossesService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly adjustments: AdjustmentsService,
    private readonly stock: StockService,
    private readonly sequences: SequencesService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== photos

  async addPhoto(user: AuthUser, file?: { buffer: Buffer; size: number }) {
    const mimeType = file && file.size <= MAX_PHOTO_BYTES ? imageType(file.buffer) : null;
    if (!mimeType) throw LossErrors.photoInvalid();
    const fingerprint = createHash('sha256').update(file!.buffer).digest('hex');
    await this.assertNewPhotos(this.db.manager, user.tenantId, [fingerprint]);
    const saved = await this.db.getRepository(LossPhoto).save({ tenantId: user.tenantId, reportId: null, uploadedBy: user.userId, mimeType, fingerprint, data: file!.buffer });
    return { id: saved.id };
  }

  private async assertNewPhotos(m: EntityManager, tenantId: string, fingerprints: string[]) {
    const [used] = await m.query(
      `SELECT r.number FROM loss_photos p JOIN loss_reports r ON r.id = p.report_id WHERE p.tenant_id = $1 AND p.fingerprint = ANY($2) AND r.status <> 'cancelled' LIMIT 1`, [tenantId, fingerprints]);
    if (used) throw LossErrors.photoUsed(used.number);
  }

  async photo(user: AuthUser, reportId: string, photoId: string) {
    await this.find(user, reportId);
    const p = await this.db.getRepository(LossPhoto).createQueryBuilder('p').addSelect('p.data').where('p.id = :photoId AND p.reportId = :reportId AND p.tenantId = :t', { photoId, reportId, t: user.tenantId }).getOne();
    if (!p) throw LossErrors.photoNotFound();
    return p;
  }

  /** Photos of forms that were never sent. */
  clearUnused() {
    return this.db.query(`DELETE FROM loss_photos WHERE report_id IS NULL AND created_at < now() - interval '1 day'`);
  }

  // =============================================================== who may what

  private witnesses(m: EntityManager, r: LossReport): Promise<Holder[]> {
    return holdersOf(m, r.tenantId, 'losses.confirm', r.branchId).then((all) => all.filter((p) => p.id !== r.reportedBy));
  }

  /** Everyone who may decide, before leaving out who had a hand in it. */
  private deciders(m: EntityManager, r: LossReport): Promise<Holder[]> {
    return (r.needsOutside ? outsidersOf : holdersOf)(m, r.tenantId, 'losses.approve', r.branchId);
  }

  private async you(m: EntityManager, user: AuthUser, r: LossReport): Promise<You> {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    const mine = r.reportedBy === user.userId, part = mine || r.witnessId === user.userId || r.decidedBy === user.userId;
    const you: You = { confirm: r.status === 'to_confirm' && !mine && covers(held.get('losses.confirm'), r.branchId), decide: false, cancel: r.status === 'to_confirm' && mine, alone: false, see: part || covers(held.get('inventory.view'), r.branchId) };
    if (r.status === 'to_approve' && held.has('losses.approve')) {
      const all = await this.deciders(m, r), others = all.filter((p) => p.id !== r.reportedBy && p.id !== r.witnessId);
      // Somebody from Atlas isn't in the lists of the business, but may do what its administrators may.
      const may = all.some((p) => p.id === user.userId) || !!user.platform;
      you.alone = may && part && !others.length && (await ownersOf(m, r.tenantId)).includes(user.userId);
      you.decide = may && (!part || you.alone);
    }
    you.see ||= you.confirm || you.decide;
    return you;
  }

  private async find(user: AuthUser, id: string, m: EntityManager = this.db.manager, lock = false) {
    const r = await m.getRepository(LossReport).findOne({ where: { id, tenantId: user.tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    const you = r && (await this.you(m, user, r));
    if (!r || !you!.see) throw LossErrors.notFound();
    return { r, you: you! };
  }

  // =================================================================== reads

  async list(user: AuthUser, q: ListLossesQuery) {
    const view = (await this.access.getAccess(user.tenantId, user.userId)).get('inventory.view');
    const params: unknown[] = [user.tenantId], p = (v: unknown) => `$${params.push(v)}`;
    const me = p(user.userId), mine = p(await this.waitingFor(user, q.branchId));
    let where = `r.tenant_id = $1 AND (${view === 'all' ? 'true' : `r.branch_id = ANY(${p(view ?? [])}::uuid[])`} OR ${me} IN (r.reported_by, r.witness_id, r.decided_by) OR r.id = ANY(${mine}::uuid[]))`;
    if (q.show === 'mine') where += ` AND r.id = ANY(${mine}::uuid[])`;
    else if (q.show === 'open') where += ` AND r.status IN ('to_confirm', 'to_approve')`;
    else if (q.show) where += ` AND r.status = ${p(q.show)}`;
    if (q.type) where += ` AND r.type = ${p(q.type)}`;
    if (q.locationId) where += ` AND r.location_id = ${p(q.locationId)}`;
    if (q.branchId) where += ` AND r.branch_id = ${p(q.branchId)}`;
    const total = (await this.db.query(`SELECT count(*)::int AS n FROM loss_reports r WHERE ${where}`, params))[0].n as number;
    const data = await this.db.query(
      `SELECT r.id, r.number, r.type, r.status, r.branch_id AS "branchId", l.name AS location, a.name AS reason, r.created_at AS "createdAt", r.decided_at AS "decidedAt", r.witness_agrees AS "witnessAgrees",
              u.full_name AS "reportedBy", d.full_name AS "decidedBy", x.goods, (SELECT count(*)::int FROM loss_photos f WHERE f.report_id = r.id) AS photos
         FROM loss_reports r JOIN locations l ON l.id = r.location_id JOIN adjustment_reasons a ON a.id = r.reason_id LEFT JOIN users u ON u.id = r.reported_by LEFT JOIN users d ON d.id = r.decided_by
         LEFT JOIN LATERAL (SELECT json_agg(json_build_object('product', p.name, 'unit', p.unit_code, 'change', y.change) ORDER BY y.position) AS goods FROM loss_report_lines y JOIN products p ON p.id = y.product_id WHERE y.report_id = r.id) x ON true
        WHERE ${where} ORDER BY r.created_at DESC, r.id LIMIT ${Number(q.limit)} OFFSET ${(q.page - 1) * q.limit}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  async summary(user: AuthUser, branchId?: string) {
    const view = (await this.access.getAccess(user.tenantId, user.userId)).get('inventory.view');
    const [row] = await this.db.query(
      `SELECT count(*) FILTER (WHERE status IN ('to_confirm', 'to_approve'))::int AS open, count(*) FILTER (WHERE status = 'approved' AND type <> 'found' AND decided_at > now() - interval '30 days')::int AS approved,
              count(*) FILTER (WHERE status = 'rejected' AND decided_at > now() - interval '30 days')::int AS rejected, count(*) FILTER (WHERE witness_agrees = false AND created_at > now() - interval '30 days')::int AS doubted
         FROM loss_reports WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) AND ($3::uuid IS NULL OR branch_id = $3)`,
      [user.tenantId, view === 'all' ? null : (view ?? []), branchId ?? null]);
    return { ...row, mine: (await this.waitingFor(user, branchId)).length };
  }

  /** Open reports this person can take the next step on. */
  private async waitingFor(user: AuthUser, branchId?: string): Promise<string[]> {
    const held = await this.access.getAccess(user.tenantId, user.userId);
    if (!held.has('losses.confirm') && !held.has('losses.approve')) return [];
    const open = await this.db.getRepository(LossReport).find({ where: { tenantId: user.tenantId, status: In(['to_confirm', 'to_approve']), ...(branchId && { branchId }) }, order: { createdAt: 'ASC' }, take: 200 });
    const mine: string[] = [];
    for (const r of open) {
      const you = await this.you(this.db.manager, user, r);
      if (you.confirm || you.decide) mine.push(r.id);
    }
    return mine;
  }

  async get(user: AuthUser, id: string) {
    const { r, you } = await this.find(user, id);
    const [place] = await this.db.query(`SELECT l.name, a.name AS reason, j.number AS adjustment FROM locations l JOIN adjustment_reasons a ON a.id = $2 LEFT JOIN stock_adjustments j ON j.id = $3 WHERE l.id = $1`, [r.locationId, r.reasonId, r.adjustmentId]);
    const lines = await this.db.query(
      `SELECT x.id, x.product_id AS "productId", p.name AS product, p.sku, p.unit_code AS unit, x.batch_id AS "batchId", b.batch_number AS batch, x.counted::float AS counted, x.change::float AS change
         FROM loss_report_lines x JOIN products p ON p.id = x.product_id LEFT JOIN batches b ON b.id = x.batch_id WHERE x.report_id = $1 ORDER BY x.position`, [id]);
    const photos = await this.db.getRepository(LossPhoto).find({ where: { reportId: id }, order: { createdAt: 'ASC' }, select: { id: true } });
    const waiting = r.status === 'to_confirm' ? await this.witnesses(this.db.manager, r) : r.status === 'to_approve' ? (await this.deciders(this.db.manager, r)).filter((p) => p.id !== r.reportedBy && p.id !== r.witnessId) : [];
    const names = await this.names([r.reportedBy, r.witnessId, r.decidedBy]);
    const name = (x: string | null) => (x ? (names.get(x) ?? null) : null);
    return {
      id: r.id, number: r.number, type: r.type, status: r.status, branchId: r.branchId, location: { id: r.locationId, name: place.name }, reason: place.reason, note: r.note, createdAt: r.createdAt,
      needsWitness: r.needsWitness, needsOutside: r.needsOutside, nobodyToConfirm: r.needsWitness && !r.witnessId && !['to_confirm', 'cancelled'].includes(r.status),
      reportedBy: name(r.reportedBy), witness: name(r.witnessId), witnessAgrees: r.witnessAgrees, witnessNote: r.witnessNote, witnessedAt: r.witnessedAt, decidedBy: name(r.decidedBy), decidedAt: r.decidedAt, decisionNote: r.decisionNote,
      adjustment: r.adjustmentId ? { id: r.adjustmentId, number: place.adjustment } : null, lines, photos: photos.map((p) => p.id), waitingFor: waiting.map((p) => p.name),
      you: { confirm: you.confirm, decide: you.decide, cancel: you.cancel, alone: you.alone },
    };
  }

  // =================================================================== steps

  async report(user: AuthUser, dto: ReportLossDto, scope: BranchScope) {
    const rules = await this.settings.getOperational(user.tenantId);
    if (!rules.lossReports) throw LossErrors.switchedOff();
    const { location, reason } = await this.adjustments.check(user, dto, scope);
    if (rules.lossPhoto && dto.type === AdjustmentType.DAMAGE && !dto.photoIds.length) throw LossErrors.photoRequired();
    const id = await this.db.transaction(async (m) => {
      const lines: { productId: string; batchId: string | null; counted: number | null; change: number }[] = [];
      for (const l of dto.lines) {
        const batchId = l.batchId ?? null;
        await this.adjustments.assertBatch(m, user.tenantId, l.productId, batchId);
        if (dto.type !== AdjustmentType.COUNT) lines.push({ productId: l.productId, batchId, counted: null, change: dto.type === AdjustmentType.FOUND ? l.quantity! : -l.quantity! });
        else {
          const [b] = await m.query('SELECT on_hand FROM stock_balances WHERE tenant_id = $1 AND location_id = $2 AND product_id = $3 AND batch_id IS NOT DISTINCT FROM $4 FOR UPDATE', [user.tenantId, location.id, l.productId, batchId]);
          lines.push({ productId: l.productId, batchId, counted: l.countedQuantity!, change: round3(l.countedQuantity! - Number(b?.on_hand ?? 0)) });
        }
      }
      if (lines.every((l) => l.change === 0)) throw LossErrors.nothingDiffers();
      const r = await m.save(m.create(LossReport, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'LSS', m), type: dto.type, locationId: location.id, branchId: location.branchId, reasonId: reason.id, note: dto.note || null,
        needsWitness: rules.lossWitness, needsOutside: rules.lossOutside, reportedBy: user.userId, status: 'to_approve' as const,
      }));
      if (r.needsWitness && (await this.witnesses(m, r)).length) await m.update(LossReport, { id: r.id }, { status: 'to_confirm' });
      await m.insert(LossReportLine, lines.map((l, position) => ({ tenantId: user.tenantId, reportId: r.id, position, ...l })));
      await this.stock.reserve(m, user, this.held(r, lines), { onShort: ({ product, available, location: at }) => LossErrors.notEnough(product.name, available, product.unitCode, at.name) });
      if (dto.photoIds.length) {
        const photos = await m.find(LossPhoto, { where: { id: In(dto.photoIds), tenantId: user.tenantId, uploadedBy: user.userId, reportId: IsNull() }, lock: { mode: 'pessimistic_write' } });
        if (photos.length !== dto.photoIds.length) throw LossErrors.photoNotFound();
        await this.assertNewPhotos(m, user.tenantId, photos.map((p) => p.fingerprint));
        await m.update(LossPhoto, { id: In(dto.photoIds) }, { reportId: r.id });
      }
      return r.id;
    });
    const r = await this.db.getRepository(LossReport).findOneByOrFail({ id });
    await this.record(user, 'reported', r, { type: r.type, reason: reason.name });
    await this.askNext(r);
    return this.get(user, id);
  }

  /** Whoever's turn it is hears about it. */
  private async askNext(r: LossReport) {
    const what = await this.inWords(r);
    if (r.status === 'to_confirm') await this.notices.tell(r.tenantId, (await this.witnesses(this.db.manager, r)).map((p) => p.id), { title: `Please look at ${r.number}`, detail: `${what}. Go and see it, then say whether it is true.`, href: href(r.id), email: true });
    if (r.status !== 'to_approve') return;
    const may = (await this.deciders(this.db.manager, r)).map((p) => p.id), others = may.filter((id) => id !== r.reportedBy && id !== r.witnessId);
    await this.notices.tell(r.tenantId, others.length ? others : may, { title: `${r.number} waits for your decision`, detail: `${what}.${r.witnessAgrees === false ? " The second person doesn't agree." : ''}`, href: href(r.id), email: true });
  }

  async confirm(user: AuthUser, id: string, dto: ConfirmLossDto) {
    const r = await this.db.transaction(async (m) => {
      const { r, you } = await this.find(user, id, m, true);
      if (r.status !== 'to_confirm') throw LossErrors.wrongStep(r.number, r.status);
      if (!you.confirm) throw r.reportedBy === user.userId ? LossErrors.ownReport() : LossErrors.notWitness();
      return m.save(Object.assign(r, { status: 'to_approve' as const, witnessId: user.userId, witnessAgrees: dto.agrees, witnessNote: dto.note || null, witnessedAt: new Date() }));
    });
    await this.record(user, dto.agrees ? 'confirmed' : 'doubted', r, dto.note ? { note: dto.note } : {});
    await this.askNext(r);
    if (!dto.agrees) await this.notices.tell(r.tenantId, (await ownersOf(this.db, r.tenantId)).filter((x) => x !== user.userId), { title: `Two people disagree about ${r.number}`, detail: `${await this.inWords(r)}. The second person says: ${dto.note}`, href: href(r.id), email: true });
    return this.get(user, id);
  }

  async decide(user: AuthUser, id: string, dto: DecideLossDto) {
    const r = await this.db.transaction(async (m) => {
      const { r, you } = await this.find(user, id, m, true);
      if (r.status !== 'to_approve') throw LossErrors.wrongStep(r.number, r.status);
      if (!you.decide) throw [r.reportedBy, r.witnessId].includes(user.userId) ? LossErrors.ownReport() : r.needsOutside ? LossErrors.outsideOnly() : LossErrors.notDecider();
      const lines = await m.find(LossReportLine, { where: { reportId: id }, order: { position: 'ASC' } });
      if (dto.approve) r.adjustmentId = await this.adjustments.fromReport(m, { ...user, userId: r.reportedBy }, { ...r, lines });
      else await this.stock.release(m, user, this.held(r, lines));
      return m.save(Object.assign(r, { status: dto.approve ? ('approved' as const) : ('rejected' as const), decidedBy: user.userId, decidedAt: new Date(), decisionNote: dto.note || null }));
    });
    await this.record(user, dto.approve ? 'approved' : 'rejected', r, dto.note ? { note: dto.note } : {});
    const what = await this.inWords(r), part = [r.reportedBy, r.witnessId];
    await this.notices.tell(r.tenantId, part.filter((x) => x !== user.userId), { title: `${r.number} was ${dto.approve ? 'approved' : 'refused'}`, detail: dto.note || (dto.approve ? 'The stock is put right.' : 'The stock stays as it was.'), href: href(id) });
    // Goods that come back are good news; a loss, or a report nobody believed, is for the owners.
    if (r.type !== AdjustmentType.FOUND || !dto.approve) {
      await this.notices.tell(r.tenantId, (await ownersOf(this.db, r.tenantId)).filter((x) => x !== user.userId && !part.includes(x)), { title: `${r.number}: ${dto.approve ? 'a loss was approved' : 'a report was refused'}`, detail: `${what}.${dto.note ? ` ${dto.note}` : ''}`, href: href(id), email: true });
    }
    return this.get(user, id);
  }

  async cancel(user: AuthUser, id: string) {
    const r = await this.db.transaction(async (m) => {
      const { r, you } = await this.find(user, id, m, true);
      if (!you.cancel) throw r.reportedBy === user.userId && r.status !== 'to_confirm' ? LossErrors.wrongStep(r.number, r.status) : LossErrors.notYours();
      await this.stock.release(m, user, this.held(r, await m.find(LossReportLine, { where: { reportId: id } })));
      return m.save(Object.assign(r, { status: 'cancelled' as const, decidedBy: user.userId, decidedAt: new Date() }));
    });
    await this.record(user, 'cancelled', r);
    return this.get(user, id);
  }

  // ================================================================= helpers

  private held(r: { locationId: string }, lines: { productId: string; batchId: string | null; change: number }[]) {
    return lines.filter((l) => l.change < 0).map((l) => ({ productId: l.productId, locationId: r.locationId, batchId: l.batchId, quantity: -l.change }));
  }

  /** "Damaged goods at Ikeja: 5 CTN Peak milk and 2 more" */
  private async inWords(r: LossReport): Promise<string> {
    const rows: { name: string; unit: string; change: string; place: string }[] = await this.db.query(
      `SELECT p.name, p.unit_code AS unit, x.change, l.name AS place FROM loss_report_lines x JOIN products p ON p.id = x.product_id JOIN locations l ON l.id = $2 WHERE x.report_id = $1 ORDER BY x.position`, [r.id, r.locationId]);
    const f = rows[0];
    return `${NOUN[r.type]} at ${f.place}: ${qty(Math.abs(Number(f.change)))} ${f.unit} ${f.name}${rows.length > 1 ? ` and ${rows.length - 1} more` : ''}`;
  }

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const rows = await this.db.query('SELECT id, full_name AS name FROM users WHERE id = ANY($1::uuid[]) UNION SELECT id, full_name FROM platform_admins WHERE id = ANY($1::uuid[])', [ids.filter(Boolean)]);
    return new Map(rows.map((x: { id: string; name: string }) => [x.id, x.name]));
  }

  private record(user: AuthUser, what: string, r: LossReport, details: Record<string, unknown> = {}) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: `loss_report.${what}`, entityType: 'loss_report', entityId: r.id, details: { number: r.number, ...details } });
  }
}
