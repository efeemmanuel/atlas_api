/**
 * Delivery cost tests against a real Postgres database (separate atlas_test_costs database,
 * emptied on every run; see common/testing/test-db.ts). Your `atlas` database is never touched.
 * Shipments are inserted directly; ShipmentsService is used only to read them.
 */
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { openTestDb } from '../../common/testing/test-db';
import { Branch } from '../branches/entities/branch.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason, ShipmentSource, ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { CostType, DeliveryCost } from './cost.entity';
import { CostsService } from './costs.service';

jest.setTimeout(60_000);

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@chifoods.com' };
const PRODUCT = '00000000-0000-4000-8000-0000000000c1';

async function expectError(p: Promise<unknown>, code: string, message?: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code, ...(message && { message }) });
}

describe('Delivery costs (real database)', () => {
  let db: DataSource, costs: CostsService;
  let lagos: Branch, abuja: Branch, musa: Driver, emeka: Driver, truck: Vehicle, van: Vehicle;
  let n = 0;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_costs', [DeliveryCost, CostType, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, Branch, Driver, Vehicle]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    const shipments = new ShipmentsService(db, db.getRepository(Shipment), db.getRepository(ShipmentLine), db.getRepository(ShipmentEvent), db.getRepository(ShipmentReason), ...(Array(9).fill(null) as [any, any, any, any, any, any, any, any, any]), { tell: async () => undefined } as any);
    const settings = { getOrganisation: async () => ({ currency: 'NGN', country: 'NG' }) };
    costs = new CostsService(db, db.getRepository(DeliveryCost), db.getRepository(CostType), shipments, settings as any, audit);

    lagos = await db.getRepository(Branch).save({ tenantId: T, code: 'LAG', name: 'Lagos' } as any);
    abuja = await db.getRepository(Branch).save({ tenantId: T, code: 'ABJ', name: 'Abuja' } as any);
    const driver = (code: string, fullName: string) =>
      db.getRepository(Driver).save({ tenantId: T, branchId: lagos.id, code, fullName, phone: '+2348030000000', licenceNumber: `LIC-${code}`, licenceExpiresAt: '2028-01-01' } as any);
    musa = await driver('DRV-00001', 'Musa Bello');
    emeka = await driver('DRV-00002', 'Emeka Obi');
    const vehicle = (code: string, registrationNumber: string) => db.getRepository(Vehicle).save({ tenantId: T, branchId: lagos.id, code, registrationNumber, type: 'truck', ownership: 'owned' } as any);
    truck = await vehicle('VEH-00001', 'LND-482-XA');
    van = await vehicle('VEH-00002', 'KJA-110-BC');
  });

  afterAll(async () => db?.destroy());

  /** A shipment with one line; `delivered` units delivered. */
  const shipment = async (extra: Partial<Shipment>, delivered: number | null = null) => {
    n += 1;
    const s = await db.getRepository(Shipment).save({
      tenantId: T,
      number: `SHP-${String(n).padStart(5, '0')}`,
      branchId: lagos.id,
      sourceType: ShipmentSource.ORDER,
      status: delivered == null ? ShipmentStatus.DISPATCHED : ShipmentStatus.DELIVERED,
      ...extra,
    });
    await db.getRepository(ShipmentLine).save({ tenantId: T, shipmentId: s.id, lineNumber: 1, productId: PRODUCT, quantityPlanned: delivered ?? 10, quantityLoaded: delivered ?? 10, quantityDelivered: delivered, batches: [] });
    return s;
  };
  const typeId = async (name: string) => (await costs.listTypes(T)).find((t) => t.name === name)!.id;

  it('two costs of 10,000 and 5,000 total 15,000; cost per unit uses what was delivered', async () => {
    const s = await shipment({ driverId: musa.id, vehicleId: truck.id }, 30);
    await costs.add(ada, s.id, { costTypeId: await typeId('Fuel'), amount: 10000, receiptReference: 'TOTAL-88123' });
    await costs.add(ada, s.id, { costTypeId: await typeId('Tolls and levies'), amount: 5000 });
    const list = await costs.list(T, s.id);
    expect(list).toMatchObject({ total: 15000, currency: 'NGN', unitsDelivered: 30, costPerUnit: 500 });
    expect(list.entries.map((e) => e.type)).toEqual(['Fuel', 'Tolls and levies']);
  });

  it('nothing delivered yet: no cost per unit', async () => {
    const s = await shipment({ driverId: musa.id, vehicleId: truck.id });
    await costs.add(ada, s.id, { costTypeId: await typeId('Fuel'), amount: 8000 });
    expect(await costs.list(T, s.id)).toMatchObject({ total: 8000, costPerUnit: null });
  });

  it('a reversal keeps both entries, corrects the total, and happens only once', async () => {
    const s = await shipment({ driverId: emeka.id, vehicleId: van.id }, 10);
    const fuel = await costs.add(ada, s.id, { costTypeId: await typeId('Fuel'), amount: 10000 });
    await costs.add(ada, s.id, { costTypeId: await typeId('Driver allowance'), amount: 5000 });
    await expectError(costs.reverse(ada, s.id, fuel.id, undefined), 'REVERSAL_REASON_REQUIRED');
    const rev = await costs.reverse(ada, s.id, fuel.id, 'Entered twice');
    expect(rev).toMatchObject({ amount: -10000, reversesId: fuel.id });
    await expectError(costs.reverse(ada, s.id, fuel.id, 'Again'), 'COST_ALREADY_REVERSED');
    await expectError(costs.reverse(ada, s.id, rev.id, 'Undo'), 'COST_IS_REVERSAL');
    const list = await costs.list(T, s.id);
    expect(list.total).toBe(5000);
    expect(list.entries).toHaveLength(3);
    expect(list.entries.find((e) => e.id === fuel.id)?.reversed).toBe(true);
  });

  it('refuses a cancelled shipment and an unknown cost type', async () => {
    const s = await shipment({ status: ShipmentStatus.CANCELLED });
    await expectError(costs.add(ada, s.id, { costTypeId: await typeId('Fuel'), amount: 100 }), 'SHIPMENT_CANCELLED', `${s.number} was cancelled; costs can't be added to it.`);
    const ok = await shipment({});
    await expectError(costs.add(ada, ok.id, { costTypeId: '00000000-0000-4000-8000-00000000dead', amount: 100 }), 'COST_TYPE_NOT_FOUND');
  });

  it('own cost types can be added', async () => {
    const t = await costs.createType(ada, 'Police checkpoint');
    const s = await shipment({ provision: 'external' as any, providerName: 'GIG Logistics' }, 5);
    await costs.add(ada, s.id, { costTypeId: t.id, amount: 2000 });
    expect((await costs.list(T, s.id)).entries[0].type).toBe('Police checkpoint');
  });

  it('reports by vehicle, driver, type and provider; respects branch scope', async () => {
    const byVehicle = await costs.report(T, { groupBy: 'vehicle' });
    const row = (label: string) => byVehicle.data.find((d) => d.label === label);
    expect(row('LND-482-XA')).toMatchObject({ total: 23000, shipments: 2, unitsDelivered: 30 }); // 15,000 + 8,000
    expect(row('KJA-110-BC')).toMatchObject({ total: 5000, shipments: 1, unitsDelivered: 10, costPerUnit: 500 });
    expect(byVehicle.total).toBe(30000); // + 2,000 on the external one

    const byDriver = await costs.report(T, { groupBy: 'driver' });
    expect(byDriver.data.find((d) => d.label === 'Musa Bello')?.total).toBe(23000);

    const byType = await costs.report(T, { groupBy: 'type' });
    expect(byType.data.find((d) => d.label === 'Fuel')?.total).toBe(18000); // 10,000 + 8,000 + (10,000 − 10,000)

    const byProvider = await costs.report(T, { groupBy: 'provider' });
    expect(byProvider.data.find((d) => d.label === 'GIG Logistics')?.total).toBe(2000);

    // An Abuja-only user sees nothing (all shipments here leave from Lagos).
    expect((await costs.report(T, { groupBy: 'branch' }, [abuja.id])).data).toEqual([]);
    expect((await costs.report(T, { groupBy: 'branch' }, [lagos.id])).data[0]).toMatchObject({ label: 'Lagos', total: 30000 });
    await expectError(costs.list(T, (await shipment({})).id, [abuja.id]), 'SHIPMENT_NOT_FOUND');
  });
});
