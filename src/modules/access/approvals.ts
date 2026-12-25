/**
 * When a second person has to agree. One rule for the whole of Atlas, asked by every place that used to decide for itself:
 *   none       nobody waits for anybody (one person runs the business)
 *   important  only where goods or money go missing: a count that differs, cash, selling below the price. An owner's own word is final
 *   all        everything, owners included
 * A business that never chose follows its size: what was picked when it started, or the people who really sign in, whichever is more.
 */
import { DataSource, EntityManager } from 'typeorm';

type Db = DataSource | EntityManager;
export const TEAM_SIZES = ['one', 'few', 'many'] as const;
export type TeamSize = (typeof TEAM_SIZES)[number];
export const APPROVAL_CHOICES = ['auto', 'none', 'important', 'all'] as const;
export type ApprovalChoice = (typeof APPROVAL_CHOICES)[number];
export type ApprovalLevel = Exclude<ApprovalChoice, 'auto'>;
/** Up to this many people it is a small team. */
export const FEW = 10;

const BY_SIZE: ApprovalLevel[] = ['none', 'important', 'all'];
export const levelFor = (choice: ApprovalChoice | null | undefined, size: TeamSize | null | undefined, people: number): ApprovalLevel =>
  choice && choice !== 'auto' ? choice : BY_SIZE[Math.max(size ? TEAM_SIZES.indexOf(size) : 0, people > FEW ? 2 : people > 1 ? 1 : 0)];

export async function approvalsOf(db: Db, tenantId: string, userId: string | null = null): Promise<{ level: ApprovalLevel; people: number; owner: boolean; cashFrom: number }> {
  const [r] = await db.query(
    `SELECT s.settings->>'approvals' AS choice, s.settings->>'teamSize' AS size, coalesce((s.settings->>'cashSecondCountFrom')::float8, 0) AS "cashFrom",
            (SELECT count(*)::int FROM users u WHERE u.tenant_id = $1 AND u.status = 'active') AS people,
            EXISTS (SELECT 1 FROM role_assignments a JOIN roles r ON r.id = a.role_id WHERE a.tenant_id = $1 AND a.user_id = $2 AND r.is_system) AS owner
       FROM (SELECT 1) one LEFT JOIN organisation_settings s ON s.tenant_id = $1`, [tenantId, userId]);
  return { level: levelFor(r.choice, r.size, r.people), people: r.people, owner: r.owner, cashFrom: r.cashFrom };
}

/** Must somebody else agree with what this person did? `routine` is everyday work; `important` is where goods or money go missing. */
export async function needsSecond(db: Db, tenantId: string, userId: string | null, what: 'routine' | 'important'): Promise<boolean> {
  const { level, owner } = await approvalsOf(db, tenantId, userId);
  return level === 'all' || (level === 'important' && what === 'important' && !owner);
}
