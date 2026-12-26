/**
 * Brings roles saved with an older permission list up to the current one when Atlas starts, once per version.
 * A role never gets more than it could do. What it held only a part of waits on the role (`waiting`), and the owners hear that there is something to choose.
 */
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource, LessThan } from 'typeorm';
import { AuditLog } from '../../common/audit/audit-log.entity';
import { JobsService } from '../../common/jobs/jobs.service';
import { Role } from './entities/role.entity';
import { PERMISSIONS, PERMISSIONS_VERSION, upgradePermissions } from './permissions.catalog';
import { OLD_STARTERS } from './permissions.old';

@Injectable()
export class RoleUpgrade implements OnModuleInit {
  private readonly logger = new Logger(RoleUpgrade.name);

  constructor(private readonly db: DataSource, private readonly jobs: JobsService) {}

  onModuleInit() {
    return this.run();
  }

  async run(): Promise<number> {
    const roles = this.db.getRepository(Role);
    const old = await roles.find({ where: { isSystem: false, permissionsVersion: LessThan(PERMISSIONS_VERSION) } });
    const tell = new Set<string>();
    for (const r of old) {
      const now = r.permissionsVersion === 27 ? await this.redo(r) : upgradePermissions(r.permissions, r.permissionsVersion);
      // Only from the version that was read: with two servers starting at once, the second changes nothing.
      const done = await roles.update({ id: r.id, tenantId: r.tenantId, permissionsVersion: r.permissionsVersion }, { ...now, permissionsVersion: PERMISSIONS_VERSION });
      if (done.affected && now.waiting.length) tell.add(r.tenantId);
    }
    for (const tenantId of tell) await this.jobs.add('roles.to_choose', { tenantId }, { tenantId, key: `roles.to_choose:${tenantId}` });
    if (old.length) this.logger.log(`Brought ${old.length} roles up to the current permission list`);
    return old.length;
  }

  /**
   * Version 27 (only ever on test databases) gave a joined permission to whoever held any part of it. What a role held before that comes from the
   * activity record, or from the roles a business started with. When neither says it, everything joined is taken off and waits.
   */
  private async redo(r: Role): Promise<Pick<Role, 'permissions' | 'waiting'>> {
    const [last] = await this.db.getRepository(AuditLog).createQueryBuilder('a')
      .where(`a.tenant_id = :t AND a.entity_id = :id AND a.action IN ('role.created', 'role.updated')`, { t: r.tenantId, id: r.id }).orderBy('a.created_at', 'DESC').limit(1).getMany();
    // Saved by a person after the short list came, or made with it: that is their choice.
    if (last ? last.createdAt >= r.updatedAt : r.updatedAt.getTime() === r.createdAt.getTime()) return { permissions: r.permissions, waiting: [] };
    const before = (last?.details?.permissionsAfter ?? last?.details?.permissions ?? OLD_STARTERS[r.name]) as string[] | undefined;
    if (before) return upgradePermissions(before, 26);
    const joined = PERMISSIONS.filter((p) => p.was && r.permissions.includes(p.key)).map((p) => p.key);
    return { permissions: r.permissions.filter((k) => !joined.includes(k)), waiting: joined.map((key) => ({ key, had: [], lacks: [] })) };
  }
}
