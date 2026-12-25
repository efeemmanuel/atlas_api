/**
 * ConsentService: the tick boxes for people who sign in, and what the Atlas team does with the words behind them.
 *   mine, agree         one person of a business (never somebody of the Atlas team looking inside)
 *   texts, publish      the words, version by version; a new version is asked again of everybody
 *   agreed, export      who said yes to what, and when
 */
import { ConflictException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { agree, nameOf, toAgree, wordsNow } from './consent';
import { AgreedFilters, ExportAgreedQuery, ListAgreedQuery, PublishDto } from './consent.dto';
import { CONSENT_KINDS, ConsentKind, ConsentText } from './consent.entity';
import { CONSENTS } from './consent.words';

const MAX_EXPORT = 50_000;
const FROM = `FROM consents c JOIN tenants t ON t.id = c.tenant_id LEFT JOIN delivery_links k ON k.id = c.link_id LEFT JOIN shipments s ON s.id = k.shipment_id`;
const ROW = `SELECT c.id, c.kind, c.version, c.name, t.name AS business, s.number AS shipment, c.created_at AS "at"`;

@Injectable()
export class ConsentService {
  constructor(@InjectDataSource() private readonly db: DataSource, private readonly audit: AuditService) {}

  /** The words in use, and whether this person still has to say yes to them. */
  async mine(user: AuthUser, kind: ConsentKind) {
    if (user.platform) return { words: await wordsNow(this.db, kind), ask: false };
    const [words, open] = await Promise.all([wordsNow(this.db, kind), toAgree(this.db, { tenantId: user.tenantId, userId: user.userId }, kind)]);
    return { words, ask: !!open };
  }

  async agree(user: AuthUser, kind: ConsentKind, version: number) {
    if (user.platform) throw new ConflictException({ code: 'NOT_FOR_YOU', message: 'Only somebody of this business can agree for themselves.' });
    await agree(this.db, { tenantId: user.tenantId, userId: user.userId, name: await nameOf(this.db, user) }, kind, version);
    return this.mine(user, kind);
  }

  // ================================================================ the Atlas team

  async texts() {
    const rows = await this.db.query(`SELECT x.kind, x.version, x.title, x.body, x.note, x.created_at AS "at", a.full_name AS "by" FROM consent_texts x LEFT JOIN platform_admins a ON a.id = x.created_by ORDER BY x.version DESC`);
    const counts: { kind: string; version: number; n: number }[] = await this.db.query(`SELECT kind, version, count(*)::int AS n FROM consents GROUP BY 1, 2`);
    const said = (kind: string, version: number) => counts.find((c) => c.kind === kind && c.version === version)?.n ?? 0;
    return CONSENT_KINDS.map((kind) => {
      const { name, when, asked, title, body } = CONSENTS[kind];
      const versions = rows.filter((r: ConsentText) => r.kind === kind).map((r: ConsentText) => ({ ...r, agreed: said(kind, r.version) }));
      if (asked) versions.push({ kind, version: 0, title, body, note: '', at: null, by: null, agreed: said(kind, 0) });
      return { kind, name, when, start: { title, body }, versions };
    });
  }

  async publish(user: AuthUser, kind: ConsentKind, dto: PublishDto) {
    const changed = () => new ConflictException({ code: 'CONSENT_CHANGED', message: 'Somebody else has just put a new version in use. Open it again and add your change to that one.' });
    if (((await wordsNow(this.db, kind))?.version ?? 0) !== dto.after) throw changed();
    await this.db.transaction(async (m) => {
      const { identifiers } = await m.createQueryBuilder().insert().into(ConsentText).values({ kind, version: dto.after + 1, title: dto.title, body: dto.body, note: dto.note ?? '', createdBy: user.userId }).orIgnore().execute();
      if (!identifiers[0]?.id) throw changed();
      await this.audit.record({ actorUserId: user.userId, action: 'consent.published', entityType: 'consent_text', entityId: identifiers[0].id, details: { name: CONSENTS[kind].name, version: dto.after + 1, note: dto.note } }, m);
    });
    return this.texts();
  }

  async agreed(q: ListAgreedQuery) {
    const { where, params } = this.where(q);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${FROM} ${where}`, params);
    const data = await this.db.query(`${ROW} ${FROM} ${where} ORDER BY c.created_at DESC, c.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    return { data, total: total as number, page: q.page, limit: q.limit };
  }

  async export(user: AuthUser, q: ExportAgreedQuery) {
    const { where, params } = this.where(q);
    const found = await this.db.query(`${ROW} ${FROM} ${where} ORDER BY c.created_at DESC, c.id LIMIT ${MAX_EXPORT}`, params);
    const headers = ['Agreed on (UTC)', 'Who', 'Business', 'To what', 'Version', 'Delivery'];
    const rows = found.map((r: any) => ({ 'Agreed on (UTC)': r.at.toISOString().slice(0, 19).replace('T', ' '), Who: r.name, Business: r.business, 'To what': CONSENTS[r.kind as ConsentKind].name, Version: r.version || 'First words', Delivery: r.shipment ?? '' }));
    await this.audit.record({ actorUserId: user.userId, action: 'consent.exported', entityType: 'consent_text', details: { rows: rows.length, format: q.format } });
    const name = `atlas-consent-${new Date().toISOString().slice(0, 10)}.${q.format}`;
    return q.format === 'csv'
      ? { buffer: writeCsv(headers, rows), type: 'text/csv; charset=utf-8', name }
      : { buffer: await writeXlsx(headers, rows, 'Consent'), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name };
  }

  private where(q: AgreedFilters) {
    const params: unknown[] = [];
    const and = ['true'];
    if (q.kind) and.push(`c.kind = $${params.push(q.kind)}`);
    if (q.q) and.push(`(c.name ILIKE $${params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`)} OR t.name ILIKE $${params.length})`);
    return { where: `WHERE ${and.join(' AND ')}`, params };
  }
}
