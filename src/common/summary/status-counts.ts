/**
 * Counts per status for a list's cards and chips, within the user's branches.
 * Table and column names are fixed strings from the calling service, never user input.
 */
import { ObjectLiteral, Repository } from 'typeorm';
import { BranchScope } from '../../modules/access/access.service';

export async function statusCounts<T extends ObjectLiteral>(
  repo: Repository<T>,
  tenantId: string,
  opts: { scope?: BranchScope; branchId?: string; branchColumn?: string; statusColumn?: string; where?: string; params?: Record<string, unknown> } = {},
): Promise<{ byStatus: Record<string, number>; total: number }> {
  const status = opts.statusColumn ?? 'status';
  const branch = opts.branchColumn ?? 'branch_id';
  const qb = repo.createQueryBuilder('x').select(`x.${status}`, 'status').addSelect('COUNT(*)', 'n').where('x.tenant_id = :tenantId', { tenantId });
  const scope = opts.scope ?? 'all';
  if (scope !== 'all') qb.andWhere(`x.${branch} = ANY(:scope)`, { scope: opts.branchId ? scope.filter((b) => b === opts.branchId) : scope });
  else if (opts.branchId) qb.andWhere(`x.${branch} = :branchId`, { branchId: opts.branchId });
  if (opts.where) qb.andWhere(opts.where, opts.params ?? {});
  const rows: { status: string; n: string }[] = await qb.groupBy(`x.${status}`).getRawMany();
  const byStatus = Object.fromEntries(rows.map((r) => [String(r.status), Number(r.n)]));
  return { byStatus, total: rows.reduce((t, r) => t + Number(r.n), 0) };
}
