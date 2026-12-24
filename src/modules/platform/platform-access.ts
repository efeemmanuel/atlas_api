/**
 * What one platform admin may do, read afresh on every request so a change applies at once.
 * Plain functions, because sign-in, AccessService and the team screens all need them.
 */
import { EntityManager, In } from 'typeorm';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformRole } from './entities/platform-role.entity';
import { PLATFORM_KEYS } from './platform-permissions';

export interface PlatformAccess { admin: PlatformAdmin; roles: PlatformRole[]; isSuper: boolean; can: string[] }

export async function platformAccess(m: EntityManager, adminId: string): Promise<PlatformAccess | null> {
  const admin = await m.findOne(PlatformAdmin, { where: { id: adminId, active: true } });
  if (!admin) return null;
  const roles = admin.roleIds.length ? await m.findBy(PlatformRole, { id: In(admin.roleIds) }) : [];
  return { admin, roles, ...allowed(roles) };
}

export function allowed(roles: PlatformRole[]) {
  const isSuper = roles.some((r) => r.isSystem);
  return { isSuper, can: isSuper ? PLATFORM_KEYS : PLATFORM_KEYS.filter((k) => roles.some((r) => r.permissions.includes(k))) };
}
