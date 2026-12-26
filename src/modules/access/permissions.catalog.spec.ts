import { findPermission, levelOf, PERMISSIONS, PERMISSION_KEYS, PERMISSIONS_VERSION, upgradePermissions } from './permissions.catalog';
import { STARTER_ROLES } from './starter-roles';

describe('permission list', () => {
  it('every permission has a name and a description, and keys and names are not repeated', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
    expect(new Set(PERMISSIONS.map((p) => p.name)).size).toBe(PERMISSIONS.length);
    for (const p of PERMISSIONS) {
      expect(p.name).toMatch(/^[A-Z][a-z]+,? .+[^.]$/);
      expect(p.description).toMatch(/^[A-Z].{15,}\.$/);
    }
  });

  it('is short enough to read, and takes over every older one just once', () => {
    expect(PERMISSIONS.length).toBeLessThanOrEqual(30);
    const old = PERMISSIONS.flatMap((p) => p.was ?? []);
    expect(new Set(old).size).toBe(old.length);
    expect(old.filter((k) => PERMISSION_KEYS.includes(k))).toEqual([]);
    for (const p of PERMISSIONS) for (const n of p.needs ?? []) expect(PERMISSION_KEYS).toContain(n);
  });

  it('nobody loses anything when the list gets shorter', () => {
    for (const p of PERMISSIONS) for (const k of [p.key, ...(p.was ?? [])]) expect(upgradePermissions([k], 26)).toContain(p.key);
    expect(upgradePermissions(['partners.view', 'partners.create', 'files.upload', 'support.use'], 26)).toEqual(['partners.view', 'partners.manage']);
    // What it can't do without comes along: changing settings needs seeing them.
    expect(upgradePermissions(['appearance.manage'], 26)).toEqual(['employees.view', 'settings.view', 'settings.manage']);
  });

  it('money and private details are not given to somebody who had none of them', () => {
    const now = upgradePermissions(['dashboard.view', 'shipments.view', 'shipments.manage', 'shipments.assign', 'pod.record', 'drivers.view', 'vehicles.manage', 'road.zones', 'employees.view'], 26);
    expect(now.filter((k) => /^(private|cash|invoices|money|settings|roles|billing)\./.test(k) || k.endsWith('.export') || k === 'pod.nocode')).toEqual([]);
    expect(upgradePermissions(['cash.view', 'cash.receive', 'private.prices', 'shipments.view'], 26)).not.toEqual(expect.arrayContaining(['cash.confirm']));
  });

  it('a role already brought up to date is left as the business set it', () => {
    expect(upgradePermissions(['shipments.view', 'shipments.manage'], PERMISSIONS_VERSION)).toEqual(['shipments.view', 'shipments.manage']);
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
      for (const k of ['cash.confirm', 'cash.payout', 'invoices.manage', 'money.correct']) expect(of('Dispatcher')).not.toContain(k);
      expect(of('Accounts')).not.toContain('cash.receive');
      expect(of('Internal control').filter((k) => levelOf(k) !== 'see')).toEqual([]);
    });
  });
});
