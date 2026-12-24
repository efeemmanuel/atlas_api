/**
 * AwayService: out of office.
 *
 * While someone is out, their open tasks go to whoever takes over (if they asked for that), new ones too, and leave requests
 * they would decide go there as well. When they are back, unfinished tasks return. The relief gets no extra permissions:
 * the work is passed on, not the keys. Nobody has to remember anything: the runner looks every minute.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { OutDto } from './staff.dto';
import { StaffAbsence } from './staff.entity';
import { StaffErrors } from './staff.errors';
import { Lines, Who, WorkplaceService } from './workplace.service';

export const mySpace = (ws: string) => (ws === ATLAS ? '/platform/my-space' : '/my-space');
/** How the audit log names a workplace: Atlas itself has no business. */
export const auditOf = (ws: string) => (ws === ATLAS ? null : ws);
const tasks = (n: number) => (n === 1 ? '1 task' : `${n} tasks`);
export const plainDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

@Injectable()
export class AwayService {
  constructor(
    private readonly db: DataSource,
    private readonly work: WorkplaceService,
    private readonly notices: NoticesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /** For the button in the top bar: am I out, for whom do I cover, and how many requests wait for me. */
  async now(who: Who) {
    if (who.guest) return { staff: false, out: null, covering: [], today: '' };
    const today = await this.work.today(who.ws);
    const l = await this.work.lines(who.ws, today);
    const mine = l.out.get(who.userId) ?? null;
    const covering = [...l.out.values()].filter((a) => a.userId !== who.userId && this.work.cover(l, a.userId) === who.userId);
    const names = await this.work.names(who.ws, [mine?.reliefId, ...covering.map((a) => a.userId)]);
    return {
      staff: true, today,
      out: mine && { startsOn: mine.startsOn, endsOn: mine.endsOn, note: mine.note, passWork: mine.passWork, onLeave: !!mine.leaveId, leaveId: mine.leaveId, relief: mine.reliefId ? { id: mine.reliefId, name: names.get(mine.reliefId) ?? '' } : null },
      covering: covering.map((a) => ({ id: a.userId, name: names.get(a.userId) ?? '', endsOn: a.endsOn })),
    };
  }

  /** Can this person take over on those days? */
  async checkRelief(ws: string, userId: string, reliefId: string | null | undefined, from: string, to: string | null, m: EntityManager = this.db.manager) {
    if (!reliefId) return;
    if (reliefId === userId) throw StaffErrors.reliefSelf();
    const name = await this.work.assertActive(ws, reliefId);
    const [away] = await m.query(`SELECT 1 FROM staff_absences WHERE tenant_id = $1 AND user_id = $2 AND closed_at IS NULL AND ($4::date IS NULL OR starts_on <= $4) AND (ends_on IS NULL OR ends_on >= $3) LIMIT 1`, [ws, reliefId, from, to]);
    if (away) throw StaffErrors.reliefAway(name);
  }

  async setOut(who: Who, dto: OutDto) {
    this.work.self(who);
    const today = await this.work.today(who.ws), endsOn = dto.endsOn ?? null;
    if (endsOn && endsOn < dto.startsOn) throw StaffErrors.datesBackwards();
    if (dto.startsOn < today) throw StaffErrors.inThePast();
    if (!dto.reliefId && (await this.work.rules(who.ws)).reliefRequired) throw StaffErrors.reliefNeeded();
    const saved = await this.db.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`staff:${who.userId}`]);
      const [clash] = await m.query(`SELECT 1 FROM staff_absences WHERE tenant_id = $1 AND user_id = $2 AND closed_at IS NULL AND ($4::date IS NULL OR starts_on <= $4) AND (ends_on IS NULL OR ends_on >= $3) LIMIT 1`, [who.ws, who.userId, dto.startsOn, endsOn]);
      if (clash) throw StaffErrors.alreadyOut();
      await this.checkRelief(who.ws, who.userId, dto.reliefId, dto.startsOn, endsOn, m);
      const row = await m.save(m.create(StaffAbsence, { tenantId: who.ws, userId: who.userId, startsOn: dto.startsOn, endsOn, reliefId: dto.reliefId ?? null, passWork: dto.passWork ?? true, note: dto.note ?? null }));
      await this.audit.record({ tenantId: auditOf(who.ws), actorUserId: who.userId, action: 'staff.out_of_office', entityType: 'staff', entityId: who.userId, details: { startsOn: dto.startsOn, endsOn, reliefId: row.reliefId, passWork: row.passWork } }, m);
      return row;
    });
    const l = await this.work.lines(who.ws, today), names = await this.work.names(who.ws, [who.userId, saved.reliefId]);
    const me = names.get(who.userId) ?? '', until = endsOn ? `until ${plainDay(endsOn)}` : 'until they say they are back', from = dto.startsOn > today ? `From ${plainDay(dto.startsOn)}, ${until}.` : `${until.replace(/^u/, 'U')}.`;
    await this.notices.tell(who.ws, this.work.firstDeciders(l, who.userId).filter((id) => id !== saved.reliefId), { title: `${me} is out of office`, detail: `${from}${saved.reliefId ? ` ${names.get(saved.reliefId)} takes over.` : ''}`, href: mySpace(who.ws), email: true });
    await this.notices.tell(who.ws, [saved.reliefId], { title: `You take over for ${me}`, detail: `${from}${saved.note ? ` ${saved.note}` : ''}`, href: mySpace(who.ws), email: true });
    await this.tick(who.ws);
    return this.now(who);
  }

  /** Takes back unfinished work and closes the absence. */
  async close(ws: string, absenceId: string, m: EntityManager = this.db.manager): Promise<number> {
    const [rows] = await m.query(`UPDATE staff_absences SET closed_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2 AND closed_at IS NULL RETURNING user_id AS "userId"`, [absenceId, ws]);
    if (!rows.length || ws === ATLAS) return 0;
    const [back] = await m.query(`UPDATE tasks SET assignee_id = passed_from_id, passed_from_id = NULL, updated_at = now() WHERE tenant_id = $1 AND passed_from_id = $2 AND status <> 'done' RETURNING id`, [ws, rows[0].userId]);
    return back.length;
  }

  /** Moves work of people who are out, and gives it back to those who returned. Safe to run as often as you like. */
  async tick(only?: string): Promise<void> {
    const open: { ws: string }[] = await this.db.query(`SELECT DISTINCT tenant_id AS ws FROM staff_absences WHERE closed_at IS NULL AND ($1::uuid IS NULL OR tenant_id = $1)`, [only ?? null]);
    for (const { ws } of open) {
      const today = await this.work.today(ws);
      const over: { id: string; userId: string }[] = await this.db.query(`SELECT id, user_id AS "userId" FROM staff_absences WHERE tenant_id = $1 AND closed_at IS NULL AND ends_on < $2`, [ws, today]);
      for (const a of over) {
        const n = await this.close(ws, a.id);
        await this.notices.tell(ws, [a.userId], { title: 'Welcome back', detail: n ? `${tasks(n)} came back to you.` : 'You are no longer out of office.', href: mySpace(ws) });
      }
      if (ws === ATLAS || !(await this.settings.isModuleEnabled(ws, 'staff'))) continue; // disconnected: nothing new is passed on, but work still comes back
      const l = await this.work.lines(ws, today);
      for (const a of l.out.values()) if (a.passWork) await this.pass(ws, a, l);
    }
  }

  private async pass(ws: string, a: StaffAbsence, l: Lines) {
    const to = this.work.cover(l, a.userId);
    if (!to) return;
    const [moved] = await this.db.query(`UPDATE tasks SET passed_from_id = coalesce(passed_from_id, assignee_id), assignee_id = $3, updated_at = now() WHERE tenant_id = $1 AND assignee_id = $2 AND status <> 'done' RETURNING id`, [ws, a.userId, to]);
    if (!moved.length) return;
    const names = await this.work.names(ws, [a.userId]);
    await this.audit.record({ tenantId: ws, action: 'staff.tasks_passed', entityType: 'staff', entityId: a.userId, details: { to, tasks: moved.length } });
    await this.notices.tell(ws, [to], { title: `${tasks(moved.length)} from ${names.get(a.userId)}`, detail: `They are with you until ${a.endsOn ? `${plainDay(a.endsOn)}` : 'they are back'}.`, href: mySpace(ws) });
  }
}
