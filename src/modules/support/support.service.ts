/**
 * SupportService: requests from businesses to the people who run Atlas, and the answers.
 *
 * Who sees what in a business: your own requests, or all of them (billing.manage).
 * A platform admin sees every business's requests; inside a business they write as Atlas.
 * When Atlas replies, the person who asked also gets an email. A failed email never blocks the reply.
 */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService } from '../access/access.service';
import { MessagingService } from '../integrations/senders.service';
import { CreateSupportRequestDto, ListSupportQuery, PlatformSupportQuery } from './dto/support.dto';
import { platformAccess } from '../platform/platform-access';
import { PlatformErrors } from '../platform/platform.errors';
import { SupportErrors } from './support.errors';
import { SupportMessage, SupportRead, SupportRequest, SupportSide, SupportStatus } from './support.entity';
import { mail } from '../templates/mail';

const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

const ROW = `r.id, r.number, r.subject, r.kind, r.urgent, r.status, r.started_by AS "startedBy", r.last_side AS "lastSide",
  r.last_message_at AS "lastMessageAt", r.created_at AS "createdAt", r.created_by AS "createdBy", coalesce(u.full_name, p.full_name) AS "createdByName"`;
const FROM = `FROM support_requests r LEFT JOIN users u ON u.id = r.created_by AND u.tenant_id = r.tenant_id LEFT JOIN platform_admins p ON p.id = r.created_by`;
/** A reply from Atlas this person ($2) hasn't opened. */
const UNREAD = `(r.last_side = 'atlas' AND NOT EXISTS (SELECT 1 FROM support_reads d WHERE d.request_id = r.id AND d.user_id = $2 AND d.read_at >= r.last_message_at))`;

@Injectable()
export class SupportService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly sequences: SequencesService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  // ============================================================ in a business

  async list(user: AuthUser, q: ListSupportQuery) {
    await this.assertMaySpeak(user);
    const params: unknown[] = [user.tenantId, user.userId];
    // Both parameters must appear in the WHERE: the count runs without the unread column.
    const where = ['r.tenant_id = $1', (await this.seesAll(user)) ? '$2::uuid IS NOT NULL' : 'r.created_by = $2', ...this.filters(q, params, 'r.subject')];
    return this.page(`${ROW}, ${UNREAD} AS unread`, `${FROM} WHERE ${where.join(' AND ')}`, params, q);
  }

  async get(user: AuthUser, id: string) {
    const r = await this.mine(user, id);
    const full = await this.full(id);
    if (!user.platform) await this.db.getRepository(SupportRead).upsert({ requestId: id, userId: user.userId, readAt: r.lastMessageAt }, ['requestId', 'userId']);
    return full;
  }

  async create(user: AuthUser, dto: CreateSupportRequestDto) {
    await this.assertMaySpeak(user);
    const side = this.side(user);
    const id = await this.db.transaction(async (m) => {
      const now = new Date();
      const r = await m.save(SupportRequest, {
        tenantId: user.tenantId, number: await this.sequences.next(user.tenantId, 'SUP', m), subject: dto.subject, kind: dto.kind, urgent: !!dto.urgent,
        status: side === SupportSide.ATLAS ? SupportStatus.ANSWERED : SupportStatus.OPEN, createdBy: user.userId, startedBy: side, lastSide: side, lastMessageAt: now,
      });
      await m.save(SupportMessage, { tenantId: user.tenantId, requestId: r.id, side, authorId: user.userId, body: dto.message, createdAt: now });
      await this.record(user, r, 'support.request_sent', m);
      return r.id;
    });
    return this.get(user, id);
  }

  async reply(user: AuthUser, id: string, message: string) {
    await this.add(user, await this.mine(user, id), this.side(user), message);
    return this.get(user, id);
  }

  async solve(user: AuthUser, id: string) {
    await this.markSolved(user, await this.mine(user, id));
    return this.get(user, id);
  }

  /** Replies from Atlas this person hasn't read: to their own requests, and what Atlas started if they see everything. */
  async unread(user: AuthUser, limit: number) {
    const all = await this.seesAll(user);
    const from = `${FROM} WHERE r.tenant_id = $1 AND (r.created_by = $2 OR ($3 AND r.started_by = 'atlas')) AND ${UNREAD}`;
    const params = [user.tenantId, user.userId, all];
    const rows: { id: string; number: string; subject: string; lastMessageAt: Date }[] = await this.db.query(`SELECT ${ROW} ${from} ORDER BY r.last_message_at DESC LIMIT ${limit}`, params);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { rows, total: total as number };
  }

  // ================================================================ for Atlas

  async listAll(q: PlatformSupportQuery) {
    const params: unknown[] = [];
    const where = this.filters(q, params, 'r.subject', 't.name');
    if (q.tenantId) where.push(`r.tenant_id = $${params.push(q.tenantId)}`);
    // Waiting for Atlas first: urgent ones, then whoever has waited longest. The rest newest first.
    const order = `(r.status = 'open') DESC, (r.status = 'open' AND r.urgent) DESC, CASE WHEN r.status = 'open' THEN r.last_message_at END ASC, r.last_message_at DESC`;
    return this.page(`${ROW}, r.tenant_id AS "tenantId", t.name AS tenant`, `${FROM} JOIN tenants t ON t.id = r.tenant_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, params, q, order);
  }

  /** What waits for Atlas, for the bell and the cards. */
  async summary() {
    const [counts] = await this.db.query(
      `SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'open' AND urgent)::int AS urgent,
              count(*) FILTER (WHERE status = 'answered')::int AS answered, count(*) FILTER (WHERE status = 'solved')::int AS solved,
              min(last_message_at) FILTER (WHERE status = 'open') AS oldest FROM support_requests`,
    );
    const newest = await this.db.query(
      `SELECT r.id, r.number, r.subject, r.urgent, r.last_message_at AS at, t.name AS tenant FROM support_requests r JOIN tenants t ON t.id = r.tenant_id
        WHERE r.status = 'open' ORDER BY r.last_message_at DESC LIMIT 8`,
    );
    return { ...counts, newest };
  }

  async getForAtlas(id: string) {
    await this.find(id);
    return this.full(id);
  }

  async replyAsAtlas(user: AuthUser, id: string, message: string) {
    await this.add(user, await this.find(id), SupportSide.ATLAS, message);
    return this.full(id);
  }

  async solveAsAtlas(user: AuthUser, id: string) {
    await this.markSolved(user, await this.find(id));
    return this.full(id);
  }

  // ================================================================== shared

  private side = (user: AuthUser) => (user.platform ? SupportSide.ATLAS : SupportSide.BUSINESS);

  /** Whoever runs Atlas speaks as Atlas here, so inside a business too they need the permission to answer. */
  private async assertMaySpeak(user: AuthUser) {
    if (user.platform && !(await platformAccess(this.db.manager, user.userId))?.can.includes('support.reply')) throw PlatformErrors.notAllowed('support.reply');
  }

  private async seesAll(user: AuthUser) {
    return (await this.access.getAccess(user.tenantId, user.userId)).has('billing.manage');
  }

  private async find(id: string) {
    const r = await this.db.getRepository(SupportRequest).findOneBy({ id });
    if (!r) throw SupportErrors.notFound();
    return r;
  }

  private async mine(user: AuthUser, id: string) {
    await this.assertMaySpeak(user);
    const r = await this.db.getRepository(SupportRequest).findOneBy({ id, tenantId: user.tenantId });
    if (!r || (r.createdBy !== user.userId && !(await this.seesAll(user)))) throw SupportErrors.notFound();
    return r;
  }

  private filters(q: ListSupportQuery, params: unknown[], ...text: string[]) {
    const where: string[] = [];
    if (q.status) where.push(`r.status = $${params.push(q.status)}`);
    if (q.kind) where.push(`r.kind = $${params.push(q.kind)}`);
    if (q.q) {
      const p = `$${params.push(like(q.q))}`;
      where.push(`(${['r.number', ...text].map((c) => `${c} ILIKE ${p}`).join(' OR ')})`);
    }
    return where;
  }

  private async page(columns: string, from: string, params: unknown[], q: ListSupportQuery, order = 'r.last_message_at DESC') {
    const data = await this.db.query(`SELECT ${columns} ${from} ORDER BY ${order}, r.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, params);
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total ${from}`, params);
    return { data, total, page: q.page, limit: q.limit };
  }

  private async full(id: string) {
    const [r] = await this.db.query(`SELECT ${ROW}, r.tenant_id AS "tenantId", t.name AS tenant, u.email AS "createdByEmail", u.phone AS "createdByPhone" ${FROM} JOIN tenants t ON t.id = r.tenant_id WHERE r.id = $1`, [id]);
    const messages = await this.db.query(
      `SELECT m.id, m.side, m.author_id AS "authorId", coalesce(u.full_name, p.full_name) AS author, m.body, m.created_at AS "createdAt"
         FROM support_messages m LEFT JOIN users u ON u.id = m.author_id AND u.tenant_id = m.tenant_id LEFT JOIN platform_admins p ON p.id = m.author_id
        WHERE m.request_id = $1 ORDER BY m.created_at, m.id`,
      [id],
    );
    return { ...r, messages };
  }

  private async add(user: AuthUser, r: SupportRequest, side: SupportSide, body: string) {
    const status = side === SupportSide.ATLAS ? SupportStatus.ANSWERED : SupportStatus.OPEN;
    await this.db.transaction(async (m) => {
      const now = new Date();
      await m.save(SupportMessage, { tenantId: r.tenantId, requestId: r.id, side, authorId: user.userId, body, createdAt: now });
      await m.update(SupportRequest, { id: r.id }, { status, lastSide: side, lastMessageAt: now });
      await this.record(user, r, 'support.replied', m);
    });
    if (side === SupportSide.ATLAS) await this.emailReply(r, body);
  }

  private async markSolved(user: AuthUser, r: SupportRequest) {
    const { affected } = await this.db.createQueryBuilder().update(SupportRequest).set({ status: SupportStatus.SOLVED }).where(`id = :id AND status <> 'solved'`, { id: r.id }).execute();
    if (!affected) throw SupportErrors.alreadySolved();
    await this.record(user, r, 'support.solved');
  }

  private async emailReply(r: SupportRequest, body: string) {
    const [person] = await this.db.query(`SELECT email, (SELECT name FROM tenants WHERE id = $2) AS business FROM users WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [r.createdBy, r.tenantId]);
    if (!person) return;
    const url = `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/support/${r.id}`;
    const { subject, html } = await mail(this.db, r.tenantId, 'atlas.support', { business: person.business, number: r.number, about: r.subject, reply: body, link: url });
    await this.messaging.emailLater(r.tenantId, person.email, subject, html);
  }

  private record(user: AuthUser, r: SupportRequest, action: string, m?: EntityManager) {
    return this.audit.record({ tenantId: r.tenantId, actorUserId: user.userId, action, entityType: 'support_request', entityId: r.id, details: { number: r.number } }, m);
  }
}
