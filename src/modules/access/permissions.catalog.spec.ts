import { findPermission, levelOf, PERMISSIONS, PERMISSION_KEYS, PERMISSIONS_VERSION, upgradePermissions, withNeeds } from './permissions.catalog';
import { OLD_NAMES } from './permissions.old';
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
    for (const p of PERMISSIONS) expect((p.was ?? []).filter((k) => k !== p.key && PERMISSION_KEYS.includes(k))).toEqual([]);
    for (const p of PERMISSIONS) for (const n of p.needs ?? []) expect(PERMISSION_KEYS).toContain(n);
  });

  const v26 = (held: string[]) => upgradePermissions(held, 26);

  it('a role that held every part of a joined permission gets it', () => {
    for (const p of PERMISSIONS.filter((x) => x.was)) {
      const parts = withNeeds([p.key]).flatMap((k) => findPermission(k)!.was ?? [k]);
      expect(v26(parts)).toMatchObject({ permissions: expect.arrayContaining([p.key]) });
      expect(v26(parts).waiting.map((w) => w.key)).not.toContain(p.key);
    }
  });

  it.each([
    ['messages.send', 'shipments.dispatch'], ['alerts.acknowledge', 'shipments.dispatch'], ['shipments.dispatch', 'shipments.dispatch'], ['billing.view', 'billing.manage'], ['support.all', 'billing.manage'],
    ['vehicles.documents', 'fleet.manage'], ['roles.assign', 'roles.manage'], ['roles.manage', 'roles.manage'], ['appearance.manage', 'settings.manage'], ['templates.send', 'settings.manage'], ['settings.manage', 'settings.manage'],
    ['pod.correct', 'pod.nocode'], ['pod.nocode', 'pod.nocode'], ['invoices.manage', 'invoices.manage'], ['private.customers', 'private.contacts'], ['partners.export', 'lists.export'],
  ])('a role with only %s does not get %s: it waits for somebody to choose', (part, joined) => {
    const now = v26([part, 'shipments.view', 'private.prices', 'employees.view', 'settings.view', 'drivers.view', 'invoices.view', 'cash.view']);
    expect(now.permissions).not.toContain(joined);
    expect(now.waiting.find((w) => w.key === joined)).toMatchObject({ had: expect.arrayContaining([part]) });
  });

  it('one part alone never gives anything that changes something, or shows private details', () => {
    for (const p of PERMISSIONS) for (const k of p.was ?? []) if (p.was!.length > 1) expect(v26([k]).permissions.filter((x) => !x.endsWith('.view') && x !== 'private.prices')).toEqual([]);
  });

  it('never brings along what it needs: that waits too', () => {
    const all = findPermission('settings.manage')!.was!;
    const now = v26(all);
    expect(now.permissions).toEqual([]);
    expect(now.waiting).toEqual([{ key: 'settings.manage', had: all, lacks: ['settings.view', 'employees.view'] }]);
  });

  it('merges of what only shows things need one part, and every older name can still be read', () => {
    expect(v26(['drivers.view'])).toEqual({ permissions: ['fleet.view'], waiting: [] });
    expect(v26(['partners.view', 'files.upload', 'support.use'])).toEqual({ permissions: ['partners.view'], waiting: [] });
    for (const p of PERMISSIONS) for (const k of p.was ?? []) expect(OLD_NAMES[k]).toBeTruthy();
  });

  it('a role already brought up to date is left as the business set it', () => {
    expect(upgradePermissions(['shipments.view', 'shipments.manage'], PERMISSIONS_VERSION)).toEqual({ permissions: ['shipments.view', 'shipments.manage'], waiting: [] });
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
