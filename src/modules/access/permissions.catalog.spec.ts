import { PERMISSIONS, PERMISSION_KEYS, PERMISSIONS_VERSION, upgradePermissions } from './permissions.catalog';

describe('permission list', () => {
  it('every permission has a name and a description, and keys and names are not repeated', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    expect(new Set(PERMISSIONS.map((p) => p.name)).size).toBe(PERMISSIONS.length);
    for (const p of PERMISSIONS) {
      expect(p.name).toMatch(/^[A-Z][a-z]+ .+[^.]$/);
      expect(p.description).toMatch(/^[A-Z].{15,}\.$/);
    }
  });

  it('roles made before the list was split keep what they could do, but analytics must be given', () => {
    const now = upgradePermissions(['shipments.view', 'shipments.manage', 'reports.view', 'ai.use'], 0);
    expect(now).toEqual(expect.arrayContaining(['shipments.assign', 'shipments.dispatch', 'shipments.deliver', 'shipments.cancel', 'dashboard.view', 'reports.export', 'ai.orders', 'ai.paperwork']));
    for (const k of ['ai.use', 'analytics.view', 'orders.view', 'employees.import']) expect(now).not.toContain(k);
  });

  it('hiding private details takes nothing from a role that could see them, and saving to files must be given', () => {
    const now = upgradePermissions(['shipments.view', 'analytics.view'], 2);
    expect(now).toEqual(expect.arrayContaining(['private.customers', 'private.staff', 'private.prices', 'analytics.sales', 'analytics.deliveries', 'analytics.costs']));
    expect(now.filter((k) => k.endsWith('.export') || k === 'private.numbers' || k === 'private.servicing')).toEqual([]);
  });

  it('what a permission needs exists, and every file download needs seeing the list', () => {
    for (const p of PERMISSIONS) for (const n of p.needs ?? []) expect(PERMISSION_KEYS).toContain(n);
    for (const p of PERMISSIONS.filter((x) => x.key.endsWith('.export') && x.key !== 'reports.export')) expect(p.needs).toEqual([`${p.key.split('.')[0]}.view`]);
  });

  it('a role already brought up to date is left as the business set it', () => {
    expect(upgradePermissions(['shipments.manage'], PERMISSIONS_VERSION)).toEqual(['shipments.manage']);
  });
});
