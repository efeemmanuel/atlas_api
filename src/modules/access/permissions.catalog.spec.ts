import { findPermission, levelOf, PERMISSIONS, PERMISSION_KEYS, PERMISSIONS_VERSION, upgradePermissions } from './permissions.catalog';
import { STARTER_ROLES } from './starter-roles';

describe('permission list', () => {
  it('every permission has a name and a description, and keys and names are not repeated', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    expect(new Set(PERMISSIONS.map((p) => p.name)).size).toBe(PERMISSIONS.length);
    for (const p of PERMISSIONS) {
      expect(p.name).toMatch(/^[A-Z][a-z]+ .+[^.]$/);
      expect(p.description).toMatch(/^[A-Z].{15,}\.$/);
    }
  });

  it('roles made before the list was split keep what they could do', () => {
    const now = upgradePermissions(['shipments.view', 'shipments.manage', 'reports.view', 'ai.use', 'counts.approve'], 0);
    expect(now).toEqual(expect.arrayContaining(['shipments.assign', 'shipments.dispatch', 'shipments.deliver', 'shipments.cancel', 'dashboard.view', 'reports.export']));
    for (const k of ['ai.use', 'counts.approve', 'partners.view', 'employees.import']) expect(now).not.toContain(k);
  });

  it('hiding private details takes nothing from a role that could see them, and saving to files must be given', () => {
    const now = upgradePermissions(['shipments.view', 'dashboard.view'], 2);
    expect(now).toEqual(expect.arrayContaining(['private.customers', 'private.staff', 'private.prices']));
    expect(now.filter((k) => k.endsWith('.export') || k === 'private.numbers' || k === 'private.servicing')).toEqual([]);
  });

  it('what a permission needs exists, and every file download needs seeing the list', () => {
    for (const p of PERMISSIONS) for (const n of p.needs ?? []) expect(PERMISSION_KEYS).toContain(n);
    for (const p of PERMISSIONS.filter((x) => x.key.endsWith('.export') && x.key !== 'reports.export')) expect(p.needs).toEqual([`${p.key.split('.')[0]}.view`]);
  });

  it('a role already brought up to date is left as the business set it', () => {
    expect(upgradePermissions(['shipments.manage'], PERMISSIONS_VERSION)).toEqual(['shipments.manage']);
  });

  describe('the roles a new business starts with', () => {
    it('hold only real permissions, each with what it needs', () => {
      for (const r of STARTER_ROLES) {
        expect(r.permissions.filter((k) => !PERMISSION_KEYS.includes(k))).toEqual([]);
        expect(r.permissions.flatMap((k) => findPermission(k)!.needs ?? []).filter((k) => !r.permissions.includes(k))).toEqual([]);
        expect(new Set(r.permissions).size).toBe(r.permissions.length);
      }
    });

    it('keep a second cash count from whoever took it first, and changes from whoever controls', () => {
      const of = (name: string) => STARTER_ROLES.find((r) => r.name === name)!.permissions;
      expect(of('Dispatcher')).toContain('cash.receive');
      for (const k of ['cash.confirm', 'cash.payout', 'payments.record']) expect(of('Dispatcher')).not.toContain(k);
      expect(of('Accounts')).not.toContain('cash.receive');
      expect(of('Internal control').filter((k) => levelOf(k) !== 'see')).toEqual(['support.use']);
    });
  });
});
