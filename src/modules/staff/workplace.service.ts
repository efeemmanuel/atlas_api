/**
 * WorkplaceService: who works here, who is above whom, and who is in today. A workplace is a business, or Atlas itself (ATLAS).
 *
 * Who decides about someone's leave: any line manager above them; while their own line manager is out, whoever covers for that
 * manager; and people with "Approve anyone's leave". Never the person themselves.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { todayIn } from '../billing/days';
import { ATLAS } from '../notices/notice.entity';
import { SettingsService } from '../settings/settings.service';
import { LeaveType, StaffAbsence, StaffProfile, StaffSettings } from './staff.entity';
import { StaffErrors } from './staff.errors';

export interface Who { ws: string; userId: string; can: (key: string) => boolean; /** Someone from Atlas inside a business: looks after it, but doesn't work there. */ guest: boolean }
export interface Lines { managers: Map<string, string>; out: Map<string, StaffAbsence>; active: Set<string> }

const FIRST_TYPES: Pick<LeaveType, 'name' | 'daysPerYear' | 'paid'>[] = [
  { name: 'Annual leave', daysPerYear: 20, paid: true }, { name: 'Sick leave', daysPerYear: 12, paid: true }, { name: 'Maternity leave', daysPerYear: 60, paid: true },
  { name: 'Compassionate leave', daysPerYear: 5, paid: true }, { name: 'Unpaid leave', daysPerYear: null, paid: false },
];

@Injectable()
export class WorkplaceService {
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  async who(user: AuthUser, atlas: boolean): Promise<Who> {
    if (atlas) return { ws: ATLAS, userId: user.userId, guest: false, can: (k) => !!user.platformCan?.includes(k) };
    const held = await this.access.getAccess(user.tenantId, user.userId);
    return { ws: user.tenantId, userId: user.userId, guest: !!user.platform, can: (k) => held.has(k) };
  }
  self(who: Who) {
    if (who.guest) throw StaffErrors.notStaff();
  }

  async today(ws: string): Promise<string> {
    return todayIn(ws === ATLAS ? 'Africa/Lagos' : (await this.settings.getOrganisation(ws)).timezone || 'Africa/Lagos');
  }

  /** A sub-query of everyone here, as (id, name, email, phone, active, owner, joined). $1 is the workplace. */
  people(ws: string): string {
    return ws === ATLAS
      ? `(SELECT id, full_name AS name, email, NULL::varchar AS phone, active, false AS owner, created_at AS joined FROM platform_admins WHERE $1::uuid IS NOT NULL)`
      : `(SELECT id, full_name AS name, email, phone, status = 'active' AS active, is_owner AS owner, created_at AS joined FROM users WHERE tenant_id = $1)`;
  }
  async names(ws: string, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map();
    const rows: { id: string; name: string }[] = await this.db.query(
      `SELECT id, name FROM ${this.people(ws)} p WHERE id = ANY($2::uuid[]) UNION ALL SELECT id, 'Platform admin (' || full_name || ')' FROM platform_admins WHERE $1 <> '${ATLAS}' AND id = ANY($2::uuid[])`, [ws, want]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }
  async assertActive(ws: string, id: string): Promise<string> {
    const [p] = await this.db.query(`SELECT name, active FROM ${this.people(ws)} p WHERE id = $2`, [ws, id]);
    if (!p?.active) throw StaffErrors.notActive();
    return p.name;
  }

  /** The leave rules; made with the usual kinds of leave the first time they are asked for. */
  async rules(ws: string): Promise<StaffSettings> {
    const repo = this.db.getRepository(StaffSettings);
    const found = await repo.findOneBy({ tenantId: ws });
    if (found) return found;
    await this.db.transaction(async (m) => {
      const made = await m.query(`INSERT INTO staff_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING RETURNING id`, [ws]);
      if (made.length) await m.insert(LeaveType, FIRST_TYPES.map((t, position) => ({ ...t, tenantId: ws, position })));
    });
    return repo.findOneByOrFail({ tenantId: ws });
  }

  /** Line managers, and who is out on that day. Only people who can still sign in count as managers. */
  async lines(ws: string, today: string, m: EntityManager = this.db.manager): Promise<Lines> {
    // One after the other: inside a transaction there is a single connection.
    const profiles = await m.getRepository(StaffProfile).find({ where: { tenantId: ws }, select: { userId: true, managerId: true } });
    const absences: StaffAbsence[] = await m.query(
      `SELECT id, user_id AS "userId", starts_on::text AS "startsOn", ends_on::text AS "endsOn", relief_id AS "reliefId", pass_work AS "passWork", note, leave_id AS "leaveId" FROM staff_absences
       WHERE tenant_id = $1 AND closed_at IS NULL AND starts_on <= $2 AND (ends_on IS NULL OR ends_on >= $2) ORDER BY leave_id NULLS FIRST, created_at`, [ws, today]);
    const active: { id: string }[] = await m.query(`SELECT id FROM ${this.people(ws)} p WHERE active`, [ws]);
    return {
      managers: new Map(profiles.flatMap((p) => (p.managerId ? [[p.userId, p.managerId] as const] : []))),
      out: new Map(absences.map((a) => [a.userId, a])),
      active: new Set(active.map((a) => a.id)),
    };
  }
  /** Everyone above a person, nearest first. */
  above({ managers }: Pick<Lines, 'managers'>, userId: string): string[] {
    const up: string[] = [];
    for (let at = managers.get(userId); at && at !== userId && !up.includes(at); at = managers.get(at)) up.push(at);
    return up;
  }
  /** Everyone under a person, at any depth. */
  under({ managers }: Pick<Lines, 'managers'>, userId: string): string[] {
    const found = new Set<string>([userId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [who, boss] of managers) if (found.has(boss) && !found.has(who)) grew = !!found.add(who);
    }
    found.delete(userId);
    return [...found];
  }
  /** Who stands in for someone who is out: their relief, or the relief's relief when that one is out too. */
  cover({ out, active }: Pick<Lines, 'out' | 'active'>, userId: string): string | null {
    const seen = new Set([userId]);
    for (let at = out.get(userId)?.reliefId; at && !seen.has(at); at = out.get(at)?.reliefId) {
      seen.add(at);
      if (active.has(at) && !out.has(at)) return at;
    }
    return null;
  }
  /** The line manager who is asked first (and who covers for them today). Empty when there is none. */
  firstDeciders(l: Lines, userId: string): string[] {
    const boss = this.above(l, userId).find((id) => l.active.has(id));
    return boss ? [boss, l.out.has(boss) ? this.cover(l, boss) : null].filter((x): x is string => !!x && x !== userId) : [];
  }
  mayDecide(who: Who, l: Lines, userId: string): boolean {
    if (who.userId === userId) return false;
    return who.can('leave.approve') || (!who.guest && (this.above(l, userId).includes(who.userId) || this.firstDeciders(l, userId).includes(who.userId)));
  }
  /** Everyone whose role lets them approve any leave. */
  async approvers(ws: string): Promise<string[]> {
    const rows: { id: string }[] = await this.db.query(
      ws === ATLAS
        ? `SELECT DISTINCT a.id FROM platform_admins a JOIN platform_roles r ON r.id = ANY(a.role_ids) WHERE a.active AND (r.is_system OR r.permissions ? 'leave.approve') AND $1::uuid IS NOT NULL`
        : `SELECT DISTINCT u.id FROM users u JOIN role_assignments a ON a.user_id = u.id AND a.tenant_id = u.tenant_id JOIN roles r ON r.id = a.role_id WHERE u.tenant_id = $1 AND u.status = 'active' AND (r.is_system OR r.permissions ? 'leave.approve')`,
      [ws]);
    return rows.map((r) => r.id);
  }
}
