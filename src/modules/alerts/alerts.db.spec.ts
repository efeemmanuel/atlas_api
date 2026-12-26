/**
 * Alert tests against a real Postgres database (separate atlas_test_alerts database, emptied on
 * every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 */
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Shipment, ShipmentStatus } from '../shipments/shipment.entity';
import { ServiceSchedule, Vehicle, VehicleDocument, VehicleDocumentType } from '../vehicles/entities/vehicle.entity';
import { Alert, AlertEvent, AlertRule, AlertRuleSettings } from './alert.entity';
import { AlertsService } from './alerts.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@horizondispatch.com' };
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

describe('Alerts (real database)', () => {
  let db: DataSource, alerts: AlertsService;
  let lagos: Branch, abuja: Branch;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_alerts', [
      Alert, AlertEvent, AlertRuleSettings, Branch, OrganisationSettings, Driver,
      Shipment, Vehicle, VehicleDocument, VehicleDocumentType, ServiceSchedule,
    ]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    alerts = new AlertsService(db, db.getRepository(Alert), db.getRepository(AlertEvent), db.getRepository(AlertRuleSettings), audit);

    lagos = await db.getRepository(Branch).save({ tenantId: T, code: 'LAG', name: 'Lagos' } as any);
    abuja = await db.getRepository(Branch).save({ tenantId: T, code: 'ABJ', name: 'Abuja' } as any);
  });

  afterAll(async () => db?.destroy());

  const openOf = (rule: AlertRule) => db.getRepository(Alert).find({ where: { tenantId: T, rule, status: 'open' as any } });

  const shortage = (shipmentId = '00000000-0000-4000-8000-0000000000f0') =>
    alerts.raiseShortage(T, { shipmentId, number: 'SHP-00004', branchId: lagos.id }, [{ lineNumber: 1, loaded: 6, received: 5, reason: '1 carton crushed' }]);

  it('a user outside the branch does not see it; closing needs a note and keeps the history', async () => {
    await shortage();
    const [a] = await openOf(AlertRule.DELIVERY_SHORTAGE);
    expect((await alerts.list(T, { page: 1, limit: 50 }, [abuja.id])).total).toBe(0);
    expect((await alerts.count(T, [lagos.id])).open).toBeGreaterThan(0);
    await expectError(alerts.get(T, a.id, [abuja.id]), 'ALERT_NOT_FOUND');

    await alerts.acknowledge(ada, a.id);
    await expectError(alerts.close(ada, a.id, undefined), 'CLOSE_NOTE_REQUIRED');
    const closed = await alerts.close(ada, a.id, 'The client was paid for the crushed carton');
    expect(closed.history.map((h) => h.action)).toEqual(['opened', 'acknowledged', 'closed']);
    await expectError(alerts.close(ada, a.id, 'again'), 'ALERT_CLOSED');
  });

  it('daily check: late shipment, vehicle document and service, licence; once each', async () => {
    await db.getRepository(Shipment).save({ tenantId: T, number: 'SHP-00009', branchId: lagos.id, status: ShipmentStatus.IN_TRANSIT, expectedDeliveryTo: day(-2) });
    const truck = await db.getRepository(Vehicle).save({ tenantId: T, branchId: lagos.id, code: 'VEH-00001', registrationNumber: 'LND-482-XA', type: 'truck', ownership: 'owned', odometerKm: 54_800 } as any);
    const insurance = await db.getRepository(VehicleDocumentType).save({ tenantId: T, name: 'Insurance', isRequired: true });
    await db.getRepository(VehicleDocument).save({ tenantId: T, vehicleId: truck.id, documentTypeId: insurance.id, expiresAt: day(-1) });
    await db.getRepository(ServiceSchedule).save({ tenantId: T, vehicleId: truck.id, name: 'Oil change', intervalKm: 5000, lastDoneAt: day(-60), lastDoneKm: 50_000, nextDueKm: 55_000 } as any);
    await db.getRepository(Driver).save({ tenantId: T, branchId: abuja.id, code: 'DRV-00001', fullName: 'Musa Bello', phone: '+2348030000000', licenceNumber: 'LAG-12345', licenceExpiresAt: day(20) } as any);

    await alerts.runChecks(T);
    await alerts.runChecks(T); // twice: still one of each
    const titles = (await db.getRepository(Alert).find({ where: { tenantId: T, status: 'open' as any } })).map((a) => a.title).sort();
    expect(titles).toEqual([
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
    await alerts.updateRules(ada, { licenceDue: { days: 10 }, shipmentLate: { enabled: false } });
    expect(await alerts.getRules(T)).toMatchObject({ licenceDue: { enabled: true, days: 10 }, shipmentLate: { enabled: false }, vehicleDue: { enabled: true } });
    await alerts.runChecks(T);
    // The licence (20 days away) is now outside the 10-day window: resolved. Late checks are off, so that alert stays.
    expect(await openOf(AlertRule.LICENCE_DUE)).toHaveLength(0);
    expect(await openOf(AlertRule.SHIPMENT_LATE)).toHaveLength(1);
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
