/**
 * Alert tests against a real Postgres database (separate atlas_test_alerts database, emptied on
 * every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Stock changes go through the real StockService, so the after-commit hook is exercised for real.
 */
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Batch, MovementType, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { Shipment, ShipmentSource, ShipmentStatus } from '../shipments/shipment.entity';
import { ServiceSchedule, Vehicle, VehicleDocument, VehicleDocumentType } from '../vehicles/entities/vehicle.entity';
import { Alert, AlertEvent, AlertRule, AlertRuleSettings } from './alert.entity';
import { AlertsService } from './alerts.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
/** The hook runs just after the commit; give it a moment. */
const settle = () => new Promise((r) => setTimeout(r, 300));

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

describe('Alerts (real database)', () => {
  let db: DataSource, stock: StockService, alerts: AlertsService;
  let rice: Product, indomie: Product, lagosWh: Location, lagos: Branch, abuja: Branch;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_alerts', [
      Alert, AlertEvent, AlertRuleSettings, Batch, StockMovement, StockBalance, Product, ProductCategory, Unit, Location, Branch, Driver,
      Shipment, Vehicle, VehicleDocument, VehicleDocumentType, ServiceSchedule,
    ]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    };
    stock = new StockService(products as any, db.getRepository(Batch), audit);
    const settings = { isModuleEnabled: async () => true };
    alerts = new AlertsService(db, db.getRepository(Alert), db.getRepository(AlertEvent), db.getRepository(AlertRuleSettings), settings as any, audit);

    lagos = await db.getRepository(Branch).save({ tenantId: T, code: 'LAG', name: 'Lagos' } as any);
    abuja = await db.getRepository(Branch).save({ tenantId: T, code: 'ABJ', name: 'Abuja' } as any);
    rice = await db.getRepository(Product).save({ tenantId: T, sku: 'RICE-50', name: 'Rice 50kg', unitCode: 'BAG', isBatchTracked: false, hasExpiry: false, reorderLevel: 20 });
    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie 40x70g', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    lagosWh = await db.getRepository(Location).save({ tenantId: T, branchId: lagos.id, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
  });

  afterAll(async () => db?.destroy());

  const move = (productId: string, quantity: number, type = MovementType.ISSUE, batchId: string | null = null) =>
    db.transaction((m) => stock.apply(m, ada, [{ productId, locationId: lagosWh.id, batchId, quantity, type, sourceType: 'test', sourceId: ada.userId }]));
  const openOf = (rule: AlertRule) => db.getRepository(Alert).find({ where: { tenantId: T, rule, status: 'open' as any } });

  it('stock falling below the reorder level opens one alert, not two; restocking resolves it', async () => {
    await move(rice.id, 100, MovementType.OPENING);
    await settle();
    expect(await openOf(AlertRule.LOW_STOCK)).toHaveLength(0);

    await move(rice.id, -85); // 15 left, reorder level 20
    await settle();
    await move(rice.id, -2); // still low: no second alert
    await settle();
    const open = await openOf(AlertRule.LOW_STOCK);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ title: 'Low stock: Rice 50kg at Lagos Main Warehouse', message: '15 BAG available at Lagos Main Warehouse; reorder level is 20.', branchId: lagos.id });

    await move(rice.id, 50, MovementType.RECEIPT);
    await settle();
    expect(await openOf(AlertRule.LOW_STOCK)).toHaveLength(0);
    const resolved = await alerts.get(T, open[0].id);
    expect(resolved).toMatchObject({ status: 'closed', autoResolved: true });
    expect(resolved.history.map((h) => h.action)).toEqual(['opened', 'resolved']);
  });

  it('a rolled-back stock change raises nothing', async () => {
    await db.transaction(async (m) => {
      await stock.apply(m, ada, [{ productId: rice.id, locationId: lagosWh.id, batchId: null, quantity: -60, type: MovementType.ISSUE, sourceType: 'test', sourceId: ada.userId }]);
      throw new Error('cancelled');
    }).catch(() => null);
    await settle();
    expect(await openOf(AlertRule.LOW_STOCK)).toHaveLength(0);
  });

  it('flags an unusually large adjustment', async () => {
    await move(rice.id, -30, MovementType.ADJUSTMENT); // 63 -> 33: 48% of stock
    await settle();
    const [a] = await openOf(AlertRule.UNUSUAL_ADJUSTMENT);
    expect(a.message).toBe('Stock was adjusted by -30 BAG (48% of 63).');
    await move(rice.id, -1, MovementType.ADJUSTMENT); // small: no alert
    await settle();
    expect(await openOf(AlertRule.UNUSUAL_ADJUSTMENT)).toHaveLength(1);
  });

  it('a user outside the branch does not see it; closing needs a note and keeps the history', async () => {
    const [a] = await openOf(AlertRule.UNUSUAL_ADJUSTMENT);
    expect((await alerts.list(T, { page: 1, limit: 50 }, [abuja.id])).total).toBe(0);
    expect((await alerts.count(T, [lagos.id])).open).toBeGreaterThan(0);
    await expectError(alerts.get(T, a.id, [abuja.id]), 'ALERT_NOT_FOUND');

    await alerts.acknowledge(ada, a.id);
    await expectError(alerts.close(ada, a.id, undefined), 'CLOSE_NOTE_REQUIRED');
    const closed = await alerts.close(ada, a.id, 'Damaged bags written off after the flood in the store');
    expect(closed.history.map((h) => h.action)).toEqual(['opened', 'acknowledged', 'closed']);
    await expectError(alerts.close(ada, a.id, 'again'), 'ALERT_CLOSED');
  });

  it('daily check: expiry, late shipment, vehicle document and service, licence; once each', async () => {
    const soon = await db.getRepository(Batch).save({ tenantId: T, productId: indomie.id, batchNumber: 'B2312', expiresAt: day(10) });
    await move(indomie.id, 40, MovementType.OPENING, soon.id);
    await db.getRepository(Shipment).save({ tenantId: T, number: 'SHP-00009', branchId: lagos.id, sourceType: ShipmentSource.ORDER, status: ShipmentStatus.IN_TRANSIT, expectedDeliveryTo: day(-2) });
    const truck = await db.getRepository(Vehicle).save({ tenantId: T, branchId: lagos.id, code: 'VEH-00001', registrationNumber: 'LND-482-XA', type: 'truck', ownership: 'owned', odometerKm: 54_800 } as any);
    const insurance = await db.getRepository(VehicleDocumentType).save({ tenantId: T, name: 'Insurance', isRequired: true });
    await db.getRepository(VehicleDocument).save({ tenantId: T, vehicleId: truck.id, documentTypeId: insurance.id, expiresAt: day(-1) });
    await db.getRepository(ServiceSchedule).save({ tenantId: T, vehicleId: truck.id, name: 'Oil change', intervalKm: 5000, lastDoneAt: day(-60), lastDoneKm: 50_000, nextDueKm: 55_000 } as any);
    await db.getRepository(Driver).save({ tenantId: T, branchId: abuja.id, code: 'DRV-00001', fullName: 'Musa Bello', phone: '+2348030000000', licenceNumber: 'LAG-12345', licenceExpiresAt: day(20) } as any);

    await alerts.runChecks(T);
    await alerts.runChecks(T); // twice: still one of each
    const titles = (await db.getRepository(Alert).find({ where: { tenantId: T, status: 'open' as any } })).map((a) => a.title).sort();
    expect(titles).toEqual([
      'Expiring soon: Indomie 40x70g batch B2312',
      'LND-482-XA: Insurance expired',
      'LND-482-XA: Oil change due',
      'Musa Bello: licence expiring',
      'SHP-00009 is late',
    ]);
    // Licence alerts belong to Abuja: a Lagos-only user doesn't see it.
    const lagosTitles = (await alerts.list(T, { page: 1, limit: 50 }, [lagos.id])).data.map((a) => a.title);
    expect(lagosTitles).not.toContain('Musa Bello: licence expiring');
  });

  it('rules can be switched off and thresholds changed', async () => {
    await alerts.updateRules(ada, { licenceDue: { days: 10 }, expiryRisk: { enabled: false } });
    expect(await alerts.getRules(T)).toMatchObject({ licenceDue: { enabled: true, days: 10 }, expiryRisk: { enabled: false, days: 30 }, lowStock: { enabled: true } });
    await alerts.runChecks(T);
    // The licence (20 days away) is now outside the 10-day window: resolved. Expiry checks are off, so that alert stays.
    expect(await openOf(AlertRule.LICENCE_DUE)).toHaveLength(0);
    expect(await openOf(AlertRule.EXPIRY_RISK)).toHaveLength(1);
  });

  it('raises a delivery shortage alert once', async () => {
    const s = { shipmentId: '00000000-0000-4000-8000-0000000000f1', number: 'SHP-00005', branchId: lagos.id };
    await alerts.raiseShortage(T, s, [{ lineNumber: 1, loaded: 6, received: 5, reason: '1 carton crushed' }]);
    await alerts.raiseShortage(T, s, [{ lineNumber: 1, loaded: 6, received: 5, reason: '1 carton crushed' }]);
    const [a, ...rest] = await openOf(AlertRule.DELIVERY_SHORTAGE);
    expect(rest).toHaveLength(0);
    expect(a.message).toBe('SHP-00005 was delivered short: line 1: 5 of 6 (1 carton crushed).');
  });
});
