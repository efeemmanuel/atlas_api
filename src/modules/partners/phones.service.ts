/**
 * PhonesService: whose number a delivery code goes to.
 *
 * Every number put in the place of another one is kept in phone_changes, with who did it. For a day, codes still go to the old number, unless an
 * owner says the new one is right. So nobody can put their own number on a customer, take the goods and "confirm" the delivery unnoticed.
 */
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, Not } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { JobsService } from '../../common/jobs/jobs.service';
import { ownersOf } from '../access/holders';
import { MessagingService } from '../integrations/senders.service';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { PhoneChange } from './entities/phone-change.entity';

const WAIT_HOURS = 24;
const REMOVED = '';
const end = (p: string) => `ending ${p.slice(-2)}`;

@Injectable()
export class PhonesService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
    private readonly messaging: MessagingService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
  ) {}

  /** A customer's number, or the one at an address, becomes another. Called just before it is saved. */
  async changed(user: AuthUser, partnerId: string, oldPhone: string | null, newPhone: string | null): Promise<void> {
    if (newPhone === oldPhone) return;
    const changes = this.db.getRepository(PhoneChange), trustedFrom = new Date(Date.now() + WAIT_HOURS * 3600_000);
    const known = await this.known(user.tenantId, partnerId);
    if (!newPhone) {
      // Remembered, or removing a number first and adding another one after would go unnoticed.
      if (oldPhone) await changes.save({ tenantId: user.tenantId, partnerId, oldPhone, newPhone: REMOVED, changedBy: user.userId, trustedFrom });
      return;
    }
    if (known.includes(newPhone)) return;
    const removed = known.length ? null : await changes.findOne({ where: { tenantId: user.tenantId, partnerId, newPhone: REMOVED }, order: { createdAt: 'DESC' } });
    const old = oldPhone ?? known[0] ?? removed?.oldPhone;
    if (!old || old === newPhone) return; // the first number this customer ever had, or the same one back
    const row = await changes.save({ tenantId: user.tenantId, partnerId, oldPhone: old, newPhone, changedBy: user.userId, trustedFrom });
    await this.jobs.add('partners.phone_changed', { id: row.id }, { tenantId: user.tenantId, inSeconds: 5 });
  }

  /** Saved numbers of a customer: their own first, then those of their addresses. */
  private async known(tenantId: string, partnerId: string): Promise<string[]> {
    const [r] = await this.db.query(
      `SELECT p.phone, (SELECT array_agg(a.contact_phone ORDER BY a.is_default DESC, a.created_at) FROM partner_addresses a WHERE a.partner_id = p.id AND a.contact_phone IS NOT NULL) AS more
         FROM partners p WHERE p.tenant_id = $1 AND p.id = $2`, [tenantId, partnerId]);
    return r ? [...new Set([r.phone, ...(r.more ?? [])].filter((x): x is string => !!x))] : [];
  }

  /** The number to send a code to: `wanted` when it is really the customer's and not just changed, else the number we trust. Null: we have none. */
  async codeNumber(tenantId: string, partnerId: string, wanted: string | null): Promise<string | null> {
    const known = await this.known(tenantId, partnerId);
    const recent = await this.db.getRepository(PhoneChange).find({ where: { tenantId, partnerId }, order: { createdAt: 'DESC' } });
    const trusted = (phone: string | null | undefined, hops = 0): string | null => {
      if (!phone) return null;
      const change = recent.find((c) => c.newPhone === phone);
      if (!change || change.confirmedAt || change.trustedFrom <= new Date()) return phone;
      return hops > 5 ? null : trusted(change.oldPhone, hops + 1); // changed twice today: back to the one before both
    };
    for (const p of [known.find((k) => k === wanted), ...known]) {
      const to = trusted(p);
      if (to) return to;
    }
    return null;
  }

  async list(user: AuthUser, partnerId: string) {
    const rows = await this.db.getRepository(PhoneChange).find({ where: { tenantId: user.tenantId, partnerId, newPhone: Not(REMOVED) }, order: { createdAt: 'DESC' }, take: 10 });
    if (!rows.length) return { rule: false, data: [] };
    const owners = await ownersOf(this.db, user.tenantId);
    const names = new Map((await this.db.query('SELECT id, full_name AS name FROM users WHERE id = ANY($1::uuid[]) UNION SELECT id, full_name FROM platform_admins WHERE id = ANY($1::uuid[])', [rows.flatMap((r) => [r.changedBy, r.confirmedBy].filter(Boolean))])).map((x: { id: string; name: string }) => [x.id, x.name]));
    return {
      rule: (await this.settings.getOperational(user.tenantId)).codeToCustomer,
      data: rows.map((r) => {
        const waiting = !r.confirmedAt && r.trustedFrom > new Date();
        return { id: r.id, oldPhone: r.oldPhone, newPhone: r.newPhone, by: names.get(r.changedBy) ?? null, at: r.createdAt, trustedFrom: r.trustedFrom, confirmedBy: names.get(r.confirmedBy) ?? null, waiting, canConfirm: waiting && mayConfirm(owners, user.userId, r) };
      }),
    };
  }

  /** An owner knows the new number is right: codes go there from now on. */
  async confirm(user: AuthUser, partnerId: string, id: string) {
    const row = await this.db.getRepository(PhoneChange).findOneBy({ id, partnerId, tenantId: user.tenantId });
    if (!row) throw new NotFoundException({ code: 'PHONE_CHANGE_NOT_FOUND', message: 'That change was not found.' });
    if (row.confirmedAt || row.trustedFrom <= new Date()) throw new ConflictException({ code: 'PHONE_ALREADY_TRUSTED', message: 'Codes already go to the new number.' });
    if (!mayConfirm(await ownersOf(this.db, user.tenantId), user.userId, row)) throw new ForbiddenException({ code: 'PHONE_CONFIRM_OWNER_ONLY', message: "Only an owner who didn't change the number can do this." });
    await this.db.getRepository(PhoneChange).update({ id }, { confirmedBy: user.userId, confirmedAt: new Date() });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'partner.phone_confirmed', entityType: 'partner', entityId: partnerId, details: { phone: end(row.newPhone) } });
    return this.list(user, partnerId);
  }

  /** After the change: the owners hear it, and so does the old number. */
  async tellAbout(id: string): Promise<void> {
    const row = await this.db.getRepository(PhoneChange).findOneBy({ id });
    if (!row || !(await this.settings.getOperational(row.tenantId)).codeToCustomer) return;
    const [who] = await this.db.query(`SELECT p.name, o.trading_name AS business, (SELECT full_name FROM users WHERE id = $2) AS by FROM partners p JOIN organisation_settings o ON o.tenant_id = p.tenant_id WHERE p.id = $1`, [row.partnerId, row.changedBy]);
    if (!who) return;
    await this.notices.tell(row.tenantId, (await ownersOf(this.db, row.tenantId)).filter((x) => x !== row.changedBy), {
      title: `The phone number of ${who.name} was changed`, detail: `By ${who.by ?? 'somebody from Atlas'}, from the number ${end(row.oldPhone)} to the one ${end(row.newPhone)}. Delivery codes go to the old number for ${WAIT_HOURS} hours, unless you say the new one is right.`, href: `/customers/${row.partnerId}`, email: true,
    });
    await this.messaging.sms(row.tenantId, row.oldPhone, `${who.business}: the phone number for your deliveries was changed to one ${end(row.newPhone)}. If you did not ask for this, please call us.`);
  }
}

/** An owner, but not about their own change, unless there is no other owner. */
const mayConfirm = (owners: string[], userId: string, row: PhoneChange) => owners.includes(userId) && (row.changedBy !== userId || owners.length === 1);
