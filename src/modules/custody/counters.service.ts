/**
 * CountersService: who may count a handover.
 *
 *   before     who counted the same goods at another stage. With "one person, one stage" on, they can't count them again.
 *   eligible   who could still count here: the right role in this branch, not yet involved, not the driver of the load, not away.
 *   pick       one of them, by chance. Never by the person who counts first: that is the point.
 *   readiness  per branch, whether there are enough people, before a business switches the rules on.
 *
 * "The same goods" are the same transfer or shipment, or the same batch. Products without batches are only followed on their transfer.
 * Going out by transfer and by shipment is one stage: whoever loads a batch may load it onto many trucks.
 */
import { Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { HOLDERS } from '../access/holders';
import { SettingsService } from '../settings/settings.service';
import { HandoverStage } from './handover.entity';

export interface Place { tenantId: string; branchId: string; stage: HandoverStage; goods: string[]; driverEmail?: string | null }
export interface Person { id: string; name: string }
const OUT = [HandoverStage.TRANSFER_DISPATCH, HandoverStage.SHIPMENT_LOADING];
const sameStage = (s: HandoverStage) => (OUT.includes(s) ? OUT : [s]);

@Injectable()
export class CountersService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
  ) {}

  /** Whoever counted these goods at another stage, and on which handover. */
  async before(m: EntityManager, p: Place): Promise<Map<string, { number: string; stage: HandoverStage }>> {
    if (!p.goods.length) return new Map();
    const rows: { userId: string; number: string; stage: HandoverStage }[] = await m.query(
      `SELECT DISTINCT ON (c.user_id) c.user_id AS "userId", h.number, h.stage FROM handovers h JOIN handover_counts c ON c.handover_id = h.id
        WHERE h.tenant_id = $1 AND h.status = 'confirmed' AND h.stage::text <> ALL($2) AND (h.goods && $3::uuid[] OR h.source_id = ANY($3::uuid[]))
        ORDER BY c.user_id, h.confirmed_at DESC`,
      [p.tenantId, sameStage(p.stage), p.goods],
    );
    return new Map(rows.map((r) => [r.userId, r]));
  }

  /** `apart`: leave out whoever counted these goods before, and the driver who takes them. */
  async eligible(m: EntityManager, p: Place, permission: string, not: (string | null | undefined)[], apart: boolean): Promise<Person[]> {
    const out = new Set(not);
    if (apart) for (const id of (await this.before(m, p)).keys()) out.add(id);
    const people: (Person & { email: string })[] = await m.query(`SELECT DISTINCT u.id, u.full_name AS name, u.email ${HOLDERS} ORDER BY u.full_name`, [p.tenantId, permission, p.branchId]);
    const away = await this.away(m, p.tenantId);
    return people.filter((x) => !out.has(x.id) && !away.has(x.id) && !(apart && this.isDriver(p, x.email))).map(({ id, name }) => ({ id, name }));
  }

  isDriver(p: Place, email: string) {
    return !!p.driverEmail && p.driverEmail.toLowerCase() === email.toLowerCase();
  }

  /** By chance. Whoever checked this person's last count sits out when at least two others could do it, so no pair becomes a habit. */
  async pick(m: EntityManager, tenantId: string, makerId: string, people: Person[]): Promise<Person | null> {
    if (!people.length) return null;
    let from = people;
    if (people.length > 2) {
      const [last] = await m.query(`SELECT checker_id AS id FROM handovers WHERE tenant_id = $1 AND maker_id = $2 AND checker_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [tenantId, makerId]);
      if (last) from = people.filter((x) => x.id !== last.id);
    }
    return from[randomInt(from.length)];
  }

  /** The people who run the business: they hear when counts had to be settled, or when the rules are loosened. */
  async owners(tenantId: string): Promise<string[]> {
    return (await this.db.query(`SELECT DISTINCT u.id FROM users u JOIN role_assignments a ON a.user_id = u.id AND a.tenant_id = u.tenant_id JOIN roles r ON r.id = a.role_id WHERE u.tenant_id = $1 AND u.status = 'active' AND r.is_system`, [tenantId])).map((r: { id: string }) => r.id);
  }

  async readiness(tenantId: string) {
    const rules = await this.settings.getOperational(tenantId);
    const rows: { id: string; name: string; makers: string[]; checkers: string[]; deciders: string[] }[] = await this.db.query(
      `SELECT b.id, b.name,
              coalesce(array_agg(DISTINCT u.full_name || '|' || u.id) FILTER (WHERE r.is_system OR r.permissions ? 'handovers.make'), '{}') AS makers,
              coalesce(array_agg(DISTINCT u.full_name || '|' || u.id) FILTER (WHERE r.is_system OR r.permissions ? 'handovers.check'), '{}') AS checkers,
              coalesce(array_agg(DISTINCT u.full_name || '|' || u.id) FILTER (WHERE r.is_system OR r.permissions ? 'handovers.decide'), '{}') AS deciders
         FROM branches b
         LEFT JOIN role_assignments a ON a.tenant_id = b.tenant_id AND (a.scope_type = 'tenant' OR b.id = ANY(a.branch_ids))
         LEFT JOIN roles r ON r.id = a.role_id
         LEFT JOIN users u ON u.id = a.user_id AND u.status = 'active'
        WHERE b.tenant_id = $1 AND b.status = 'active' AND EXISTS (SELECT 1 FROM locations l WHERE l.tenant_id = b.tenant_id AND l.branch_id = b.id AND l.status = 'active')
        GROUP BY b.id, b.name ORDER BY b.name`,
      [tenantId],
    );
    const name = (x: string) => x.slice(0, x.lastIndexOf('|'));
    return {
      branches: rows.map((b) => {
        const counters = [...new Set([...b.makers, ...b.checkers])];
        const need = rules.countStagesApart ? 4 : 2;
        const supervisors = rules.supervisorAfter > 0 && [...new Set([...counters, ...b.deciders])].length <= 2;
        const problem = !b.makers.length ? 'Nobody can start a count here.'
          : !b.checkers.length ? 'Nobody can check a count here.'
          : counters.length < 2 ? 'Only one person can count here. It takes two.'
          : counters.length < need ? `${counters.length} people can count here. For different people at arrival and at departure it takes 4.`
          : supervisors || (rules.supervisorAfter > 0 && !b.deciders.length) ? 'Nobody is left to settle counts that differ.' : null;
        return { id: b.id, name: b.name, counters: counters.map(name), checkers: b.checkers.map(name), deciders: b.deciders.map(name), problem };
      }),
    };
  }

  /** Out of office today, where the business uses staff management. */
  private async away(m: EntityManager, tenantId: string): Promise<Set<string>> {
    if (!(await this.settings.isModuleEnabled(tenantId, 'staff'))) return new Set();
    const rows: { id: string }[] = await m.query(
      `SELECT a.user_id AS id FROM staff_absences a JOIN organisation_settings o ON o.tenant_id::text = a.tenant_id::text
        WHERE a.tenant_id = $1 AND a.closed_at IS NULL AND a.starts_on <= (now() AT TIME ZONE o.timezone)::date AND (a.ends_on IS NULL OR a.ends_on >= (now() AT TIME ZONE o.timezone)::date)`,
      [tenantId],
    );
    return new Set(rows.map((r) => r.id));
  }
}
