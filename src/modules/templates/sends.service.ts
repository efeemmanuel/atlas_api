/**
 * SendsService: a message somebody wrote themselves, sent to many people, now or on a day they chose.
 * A business writes to its customers or its people, the Atlas team to the businesses. The words are kept as they were when it was sent off;
 * who gets it is looked up when it goes. Customers get it only if they agreed to news and didn't ask for no messages.
 *   SEND_JOB   when its time comes: writes down who gets it and makes one job for each
 *   MAIL_JOB   one email. After a stop halfway it isn't sent again: twice the same news is worse than none.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { JobRun, JobsService } from '../../common/jobs/jobs.service';
import { AccessService, BranchScope } from '../access/access.service';
import { MessagingService } from '../integrations/senders.service';
import { FREE, kindOf } from './kinds';
import { compose, lookOf } from './mail';
import { Audience, MessageSend, MessageSendPerson } from './template.entity';
import { AudienceQuery, ListSendsQuery, SendDto } from './templates.dto';
import { TemplateErrors } from './templates.errors';
import { TemplatesService, Whose } from './templates.service';

export const SEND_JOB = 'templates.send';
export const MAIL_JOB = 'templates.mail';
const YEAR = 366 * 86_400_000;

const LIST = `SELECT s.id, s.name, s.subject, s.audience, s.picked IS NULL AS everyone, jsonb_array_length(s.picked) AS chosen, s.status, s.send_at AS "sendAt", s.created_at AS "createdAt", coalesce(u.full_name, a.full_name) AS "createdBy",
    p.total, p.sent, p.failed
  FROM message_sends s LEFT JOIN users u ON u.id = s.created_by LEFT JOIN platform_admins a ON a.id = s.created_by
  LEFT JOIN LATERAL (SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed FROM message_send_people WHERE send_id = s.id) p ON true`;

@Injectable()
export class SendsService {
  constructor(
    private readonly db: DataSource,
    private readonly templates: TemplatesService,
    private readonly access: AccessService,
    private readonly messaging: MessagingService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
  ) {}

  /** Who can be written to: names to choose from, and how many there are in all. */
  async audience(w: Whose, q: AudienceQuery) {
    const branches = await this.branches(w);
    this.check(w, q.audience);
    const { sql, params } = who(q.audience, w.ws, null, branches);
    const search = q.q ? ` WHERE name ILIKE $${params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`)} OR business ILIKE $${params.length}` : '';
    const [{ total }] = await this.db.query(`SELECT count(*)::int AS total FROM (${sql}) x${search}`, params);
    const data = await this.db.query(`SELECT id, name, business FROM (${sql}) x${search} ORDER BY coalesce(nullif(business, ''), name), id LIMIT ${q.limit}`, params);
    return { data, total: total as number };
  }

  async send(w: Whose, templateId: string, dto: SendDto) {
    const t = await this.templates.mine(w, templateId);
    if (t.kind !== FREE) throw TemplateErrors.notByHand();
    this.check(w, dto.audience);
    const branches = await this.branches(w);
    const at = dto.at ? new Date(dto.at) : new Date();
    const wait = at.getTime() - Date.now();
    if (wait < -5 * 60_000 || wait > YEAR) throw TemplateErrors.badDay();
    const { sql, params } = who(dto.audience, w.ws, dto.ids ?? null, branches);
    const [{ n }] = await this.db.query(`SELECT count(*)::int AS n FROM (${sql}) x`, params);
    if (!n) throw TemplateErrors.nobody();
    const id = await this.db.transaction(async (m) => {
      const s = await m.save(m.create(MessageSend, { tenantId: w.ws, templateId, name: t.name, subject: t.subject, body: t.body, audience: dto.audience, picked: dto.ids ?? null, branches, sendAt: at, createdBy: w.user.userId }));
      await this.jobs.add(SEND_JOB, { id: s.id }, { tenantId: w.atlas ? null : w.ws, inSeconds: Math.max(0, Math.ceil(wait / 1000)), manager: m });
      await this.audit.record({ tenantId: w.atlas ? null : w.ws, actorUserId: w.user.userId, action: 'template.sent', entityType: 'message_template', entityId: templateId, details: { name: t.name, to: dto.audience, people: n, at: at.toISOString() } }, m);
      return s.id;
    });
    return this.get(w, id);
  }

  async list(w: Whose, q: ListSendsQuery) {
    const total = await this.db.getRepository(MessageSend).countBy({ tenantId: w.ws });
    const data = await this.db.query(`${LIST} WHERE s.tenant_id = $1 ORDER BY (s.status = 'waiting') DESC, s.send_at DESC, s.id LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, [w.ws]);
    return { data, total, page: q.page, limit: q.limit };
  }

  async get(w: Whose, id: string) {
    const [s] = await this.db.query(`${LIST} WHERE s.tenant_id = $1 AND s.id = $2`, [w.ws, id]);
    if (!s) throw TemplateErrors.sendNotFound();
    const x = await this.db.getRepository(MessageSend).findOneByOrFail({ id });
    const k = kindOf(FREE, w.atlas)!;
    const people = await this.db.query(`SELECT id, name, business, email, status, problem FROM message_send_people WHERE send_id = $1 ORDER BY (status = 'failed') DESC, name LIMIT 500`, [id]);
    return { ...s, people, preview: compose(k, x, Object.fromEntries(k.fields.map((f) => [f.key, f.sample])), await lookOf(this.db, w.ws)) };
  }

  /** Before it goes, by anybody who may send. */
  async cancel(w: Whose, id: string) {
    const s = await this.get(w, id);
    const { affected } = await this.db.getRepository(MessageSend).update({ id, tenantId: w.ws, status: 'waiting' }, { status: 'cancelled' });
    if (!affected) throw TemplateErrors.tooLate();
    await this.audit.record({ tenantId: w.atlas ? null : w.ws, actorUserId: w.user.userId, action: 'template.send_cancelled', entityType: 'message_send', entityId: id, details: { name: s.name } });
    return this.get(w, id);
  }

  // ================================================================ in the background

  /** May run twice: people already written down aren't written down again, and each has one job. */
  async start({ id }: { id: string }) {
    const repo = this.db.getRepository(MessageSend);
    await repo.update({ id, status: 'waiting' }, { status: 'sending' });
    const s = await repo.findOneBy({ id });
    if (s?.status !== 'sending') return;
    const [t] = await this.db.query(`SELECT status FROM tenants WHERE id = $1`, [s.tenantId]);
    if (t?.status === 'suspended') return void (await repo.update({ id }, { status: 'cancelled' }));
    await this.db.transaction(async (m) => {
      const { sql, params } = who(s.audience, s.tenantId, s.picked, s.branches);
      const added: { id: string }[] = await m.query(
        `INSERT INTO message_send_people (send_id, person_id, name, business, email) SELECT $${params.push(s.id)}::uuid, x.id, left(x.name, 200), left(x.business, 200), x.email FROM (${sql}) x ON CONFLICT DO NOTHING RETURNING id`, params);
      for (const p of added) await this.jobs.add(MAIL_JOB, { id: p.id }, { tenantId: t ? s.tenantId : null, key: `${MAIL_JOB}:${p.id}`, manager: m });
    });
    await this.finish(id);
  }

  async one({ id }: { id: string }, run?: Pick<JobRun, 'interrupted'>) {
    const people = this.db.getRepository(MessageSendPerson);
    const p = await people.findOneBy({ id });
    if (p?.status !== 'waiting') return;
    if (run?.interrupted) return this.failed({ id }, 'Atlas stopped while sending it, so it may not have gone.');
    const s = await this.db.getRepository(MessageSend).findOneByOrFail({ id: p.sendId });
    const k = kindOf(FREE, s.audience === 'businesses')!;
    const { subject, html } = compose(k, s, { name: p.name, ...(p.business && { business: p.business }) }, await lookOf(this.db, s.tenantId));
    const r = await this.messaging.email(s.tenantId, p.email, subject, html);
    if (r.again) throw new Error(r.error);
    if (!r.sent) return this.failed({ id }, r.error ?? 'The service refused it.');
    await people.update(id, { status: 'sent', problem: null });
    await this.finish(p.sendId);
  }

  async failed({ id }: { id: string }, reason: string) {
    const p = await this.db.getRepository(MessageSendPerson).findOneBy({ id });
    if (!p) return;
    await this.db.getRepository(MessageSendPerson).update({ id, status: 'waiting' }, { status: 'failed', problem: reason.slice(0, 300) });
    await this.finish(p.sendId);
  }

  private async finish(id: string) {
    await this.db.query(`UPDATE message_sends SET status = 'done' WHERE id = $1 AND status = 'sending' AND NOT EXISTS (SELECT 1 FROM message_send_people WHERE send_id = $1 AND status = 'waiting')`, [id]);
  }

  private check(w: Whose, a: Audience) {
    if ((a === 'businesses') !== w.atlas) throw TemplateErrors.audience();
  }
  private async branches(w: Whose): Promise<string[] | null> {
    if (w.atlas) return null;
    const scope: BranchScope = await this.access.requireScope(w.user, 'templates.send');
    return scope === 'all' ? null : [...scope];
  }
}

/** Everybody of one kind who has an email address: id, name, business, email. Picked = only these. Branches = only customers and people of these. */
function who(a: Audience, tenantId: string, picked: string[] | null, branches: string[] | null) {
  const params: unknown[] = [];
  const p = (v: unknown) => `$${params.push(v)}`;
  const only = (id: string) => (picked ? ` AND ${id} = ANY(${p(picked)}::uuid[])` : '');
  if (a === 'businesses')
    return { params, sql: `SELECT t.id, u.name, t.name AS business, u.email FROM tenants t JOIN LATERAL (SELECT full_name AS name, email FROM users WHERE tenant_id = t.id AND is_owner AND status = 'active' ORDER BY created_at LIMIT 1) u ON true WHERE t.status <> 'suspended'${only('t.id')}` };
  if (a === 'people')
    return { params, sql: `SELECT u.id, u.full_name AS name, '' AS business, u.email FROM users u WHERE u.tenant_id = ${p(tenantId)} AND u.status = 'active'${only('u.id')}${branches ? ` AND EXISTS (SELECT 1 FROM role_assignments r WHERE r.user_id = u.id AND r.tenant_id = u.tenant_id AND r.branch_ids && ${p(branches)}::uuid[])` : ''}` };
  return { params, sql: `SELECT c.id, c.name, '' AS business, c.email FROM partners c WHERE c.tenant_id = ${p(tenantId)} AND c.is_customer AND c.status = 'active' AND coalesce(c.email, '') <> '' AND c.updates_by IS DISTINCT FROM 'none' AND c.news_agreed_at IS NOT NULL${only('c.id')}${branches ? ` AND (c.branch_id IS NULL OR c.branch_id = ANY(${p(branches)}::uuid[]))` : ''}` };
}
