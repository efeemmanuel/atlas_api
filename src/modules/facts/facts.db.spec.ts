/** The permanent figures, against a real Postgres database (atlas_test_facts), with sums small enough to check by hand. */
import { BUS_ENTITIES, BusLine, BusTicket, BusTrip, Terminal } from '../passengers/bus.entity';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { SalesInvoice, SalesInvoiceLine, SalesPayment } from '../invoices/invoice.entity';
import { ProductionReceipt } from '../production/production-receipt.entity';
import { RoadEvent } from '../road/road.entity';
import { CASH_ENTITIES, CashCollection, CashHandover } from '../cash/cash.entity';
import { HIRE_ENTITIES, HireCharge, HirePayment, VehicleHire } from '../hires/hire.entity';
import { TripMoney } from '../trips/trip.entity';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant } from '../auth/entities/tenant.entity';
import { CostType, DeliveryCost } from '../costs/cost.entity';
import { AdjustmentType, StockAdjustment } from '../inventory/entities/documents.entity';
import { StockMovement } from '../inventory/entities/stock.entity';
import { Location } from '../locations/entities/location.entity';
import { Order, OrderLine } from '../orders/order.entity';
import { Product } from '../products/entities/product.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { Shipment, ShipmentEvent, ShipmentLine } from '../shipments/shipment.entity';
import { ShipmentArrival, VehicleTrail } from '../tracking/position.entity';
import { Vehicle, ServiceRecord } from '../vehicles/entities/vehicle.entity';
import { DayTotal, FactProgress, RoadSpeed, TripFact } from './facts.entity';
import { FactsService } from './facts.service';

jest.setTimeout(60_000);
const [BRANCH, P1, P2, CUSTOMER, DRIVER, USER] = Array.from({ length: 6 }, () => randomUUID());

describe('Permanent figures (real database)', () => {
  let db: DataSource, facts: FactsService, T: string, OTHER: string, n = 0;
  const repo = (e: any) => db.getRepository<any>(e);
  const totals = (kind: string, tenantId = T) => repo(DayTotal).find({ where: { tenantId, kind }, order: { day: 'ASC', amount: 'ASC' } });
  const order = async (total: number, extra: object = {}, tenantId = T) => {
    const o = await repo(Order).save({ tenantId, number: `ORD-${++n}`, branchId: BRANCH, customerPartnerId: CUSTOMER, deliveryAddress: {}, orderDate: '2026-11-02', currency: 'NGN', createdBy: USER, status: 'confirmed', total, subtotal: total, ...extra });
    await repo(OrderLine).save({ tenantId, orderId: o.id, lineNumber: 1, productId: P1, shipFromLocationId: BRANCH, quantity: total / 100, unitPrice: 100, lineTotal: total });
    return o;
  };
  const vehicle = () => repo(Vehicle).save({ tenantId: T, branchId: BRANCH, code: `V-${++n}`, registrationNumber: `LSR-${n}-XA`, type: 'truck' });
  const trip = async (extra: any = {}) => {
    const v = await vehicle();
    const s = await repo(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: BRANCH, sourceType: 'direct', customerPartnerId: CUSTOMER, driverId: DRIVER, vehicleId: v.id, status: 'delivered', destinationAddress: { city: 'Ikeja', latitude: 6.6, longitude: 3.35 }, dispatchedAt: new Date('2026-11-02T23:30:00Z'), deliveredAt: new Date('2026-11-03T00:30:00Z'), onTime: true, ...extra });
    await repo(ShipmentLine).save([{ tenantId: T, shipmentId: s.id, lineNumber: 1, productId: P1, quantityPlanned: 10, quantityLoaded: 8 }, { tenantId: T, shipmentId: s.id, lineNumber: 2, productId: P2, quantityPlanned: 5 }]);
    return s;
  };
  /** North along one road: 0.01 degree is 1.112 km. */
  const seen = (s: any, at: string, lat: number) => repo(VehicleTrail).insert({ tenantId: s.tenantId, shipmentId: s.id, vehicleId: s.vehicleId, latitude: lat, longitude: 3.355, seenAt: new Date(at) });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_facts', [...BUS_ENTITIES, Tenant, OrganisationSettings, Order, OrderLine, StockMovement, StockAdjustment, CostType, DeliveryCost, Shipment, ShipmentLine, ShipmentEvent, ShipmentArrival, VehicleTrail, Vehicle, ServiceRecord, Location, Product, ProductionReceipt, SalesInvoice, SalesInvoiceLine, SalesPayment, DayTotal, TripFact, RoadSpeed, FactProgress, TripMoney, RoadEvent, ...CASH_ENTITIES, ...HIRE_ENTITIES]);
    facts = new FactsService(db);
    for (const name of ['Eze Foods', 'Okoro Riders']) {
      const t = await repo(Tenant).save({ name, slug: name.toLowerCase().replace(' ', '-'), country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: t.id, tradingName: name, country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', language: 'en', settings: {} });
      if (T) OTHER = t.id;
      else T = t.id;
    }
    await repo(Product).save([{ id: P1, tenantId: T, sku: 'RICE', name: 'Rice', unitCode: 'bag', weightKg: 50, createdBy: USER }, { id: P2, tenantId: T, sku: 'SALT', name: 'Salt', unitCode: 'bag', weightKg: 2, createdBy: USER }]);
  });
  beforeEach(async () => {
    for (const e of [DayTotal, TripFact, RoadSpeed, FactProgress, OrderLine, Order, StockMovement, DeliveryCost, ShipmentArrival, VehicleTrail, ShipmentLine, Shipment]) await repo(e).createQueryBuilder().delete().execute();
  });
  afterAll(() => db?.destroy());

  it('counts passengers, empty seats and ticket money, less what went back', async () => {
    const [a, b] = await repo(Terminal).save([{ tenantId: T, branchId: BRANCH, name: 'Jibowu', city: 'Lagos' }, { tenantId: T, branchId: BRANCH, name: 'Utako', city: 'Abuja' }]);
    const line = await repo(BusLine).save({ tenantId: T, fromId: a.id, toId: b.id, fare: 15000, minutes: 600 });
    const at = new Date('2026-11-10T08:00:00Z');
    const t = await repo(BusTrip).save({ tenantId: T, number: 'TRP-1', lineId: line.id, branchId: BRANCH, toBranchId: BRANCH, departsAt: at, minutes: 600, fare: 15000, seats: 14, driverId: DRIVER, status: 'departed', departedAt: at });
    const ticket = (n: number, more: object) => repo(BusTicket).save({ tenantId: T, tripId: t.id, number: `TKT-${n}`, seat: n, name: 'Ngozi Eze', fare: 15000, paidBy: 'cash', paidAt: new Date('2026-11-09T10:00:00Z'), token: `t${n}`, ...more });
    await ticket(1, { status: 'boarded' }); await ticket(2, { status: 'boarded' }); await ticket(3, { status: 'cancelled', refunded: true, refundedAt: at }); await ticket(4, { status: 'missed', paidBy: null, paidAt: null });
    await facts.refresh();
    expect([(await totals('ticket.paid'))[0], (await totals('ticket.refunded'))[0], (await totals('bus.trip'))[0]]).toMatchObject([{ day: '2026-11-09', count: 3, amount: 45000, reason: 'cash' }, { day: '2026-11-10', amount: 15000 }, { day: '2026-11-10', driverId: DRIVER, count: 2, quantity: 12 }]);
  });

  it('takes along what vehicles given out and cash on delivery bring in', async () => {
    const of = async (kind: string) => (await totals(kind)).reduce((t: number, x: any) => t + x.amount, 0);
    const v = await vehicle();
    const h = await repo(VehicleHire).save({ tenantId: T, number: 'HIR-00001', branchId: BRANCH, vehicleId: v.id, driverId: DRIVER, every: 'week', amount: 15000, currency: 'NGN', startsOn: '2026-11-01', firstDueOn: '2026-11-08', createdBy: USER });
    const [one, two] = await repo(HireCharge).save([{ tenantId: T, hireId: h.id, n: 0, dueOn: '2026-11-08', amount: 15000, paid: 6000 }, { tenantId: T, hireId: h.id, n: 1, dueOn: '2026-11-15', amount: 15000 }]);
    const pay = await repo(HirePayment).save({ tenantId: T, number: 'HPY-00001', hireId: h.id, amount: 6000, method: 'cash', paidOn: '2026-11-08', parts: [], recordedBy: USER });
    const c = await repo(CashCollection).save({ tenantId: T, shipmentId: P1, branchId: BRANCH, driverId: DRIVER, customerPartnerId: CUSTOMER, currency: 'NGN', expected: 9000, collected: 9000, method: 'cash', feeFrom: 'goods', feeKept: 1500, forClient: 7500, status: 'handing' });
    await facts.refresh();
    expect([await of('hire.charged'), await of('hire.paid'), (await totals('hire.charged'))[0]]).toMatchObject([30000, 6000, { day: '2026-11-08', driverId: DRIVER, vehicleId: v.id }]);
    expect(await totals('cash.collected')).toEqual([]); // still being counted: nobody learns it here

    await repo(CashCollection).update(c.id, { status: 'office' });
    const g = await repo(CashHandover).save({ tenantId: T, number: 'CSH-00001', branchId: BRANCH, driverId: DRIVER, currency: 'NGN', expected: 9000, counted: 8000, countedBy: USER, status: 'confirmed', confirmedAt: new Date('2026-11-09T10:00:00Z'), short: 1000 });
    await repo(HireCharge).update(one.id, { status: 'let_off' });
    await repo(HireCharge).update(two.id, { status: 'let_off' });
    await repo(HirePayment).update(pay.id, { reversedAt: new Date() });
    await facts.refresh();
    expect([await of('hire.charged'), await of('hire.paid')]).toEqual([6000, 0]);
    expect([await of('cash.collected'), await of('cash.for_client'), await of('cash.short')]).toEqual([9000, 7500, 1000]);
    await repo(CashHandover).update(g.id, { short: 0 }); // brought later
    await facts.refresh();
    expect(await totals('cash.short')).toEqual([]);
  });

  it('adds up each day, and works a day out again when something in it changes', async () => {
    const a = await order(1000);
    await order(500);
    await order(300, { status: 'draft' });
    await order(700, {}, OTHER);
    await facts.refresh();
    await facts.refresh(); // twice must not count twice
    expect(await totals('orders')).toMatchObject([{ day: '2026-11-02', branchId: BRANCH, partnerId: CUSTOMER, count: 2, amount: 1500 }]);
    expect(await totals('sales')).toMatchObject([{ productId: P1, quantity: 15, amount: 1500 }]);
    expect(await totals('orders', OTHER)).toMatchObject([{ count: 1, amount: 700 }]);

    await repo(Order).update(a.id, { status: 'cancelled' });
    await facts.refresh();
    expect(await totals('orders')).toMatchObject([{ count: 1, amount: 500 }]);
    expect(await totals('sales')).toMatchObject([{ quantity: 5, amount: 500 }]);
    expect(await totals('orders.cancelled')).toMatchObject([{ count: 1, amount: 1000 }]);
    await repo(Order).update({ tenantId: T, status: 'confirmed' as any }, { status: 'cancelled' });
    await facts.refresh();
    expect(await totals('sales')).toEqual([]); // the last one of its day, too
  });

  it('at night, a record that moved to another day leaves the old one', async () => {
    const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    const o = await order(1000, { orderDate: day(5) });
    await facts.refresh();
    await repo(Order).update(o.id, { orderDate: day(3) });
    await facts.refresh();
    await facts.again();
    expect((await totals('orders')).map((t: any) => t.day)).toEqual([day(3)]);
  });

  it('stock goes on the business’s own day, and a reversed cost is worth nothing', async () => {
    // Half past eleven at night in London is the next day in Lagos.
    await repo(StockMovement).insert([['adjustment', -2, 'Damaged'], ['adjustment', -1, 'Damaged'], ['production', 100, null]].map(([type, quantity, reasonCode]) => ({ tenantId: T, productId: P1, locationId: BRANCH, branchId: BRANCH, type, quantity, reasonCode, sourceType: 'test', sourceId: USER, occurredAt: new Date('2026-11-02T23:30:00Z'), createdBy: USER })));
    const s = await trip();
    const fuel = await repo(CostType).save({ tenantId: T, name: 'Fuel' });
    const cost = (amount: number, more = {}) => repo(DeliveryCost).save({ tenantId: T, shipmentId: s.id, costTypeId: fuel.id, amount, currency: 'NGN', costDate: '2026-11-03', recordedBy: USER, ...more });
    await cost(9000);
    const wrong = await cost(5000);
    await cost(-5000, { reversesId: wrong.id });
    await facts.refresh();
    expect(await totals('stock.adjustment')).toMatchObject([{ day: '2026-11-03', reason: 'Damaged', count: 2, quantity: -3 }]);
    expect(await totals('stock.production')).toMatchObject([{ quantity: 100 }]);
    expect(await totals('cost')).toMatchObject([{ reason: 'Fuel', driverId: DRIVER, count: 1, amount: 9000 }]);
  });

  it('what production used, and how far that was from the recipe', async () => {
    const r = await repo(ProductionReceipt).save({ tenantId: T, branchId: BRANCH, locationId: BRANCH, productId: P1, number: 'PRD-1', quantity: 100, producedAt: '2026-11-03', status: 'posted', createdBy: USER, recipeId: USER,
      materials: [{ productId: USER, expected: 50, used: 53.5, off: true, reason: 'Wet flour', batches: [] }, { productId: BRANCH, expected: 100, used: 100, off: false, reason: null, batches: [] }] } as any);
    await facts.refresh();
    expect((await totals('material.used')).map((x: any) => x.quantity).sort()).toEqual([100, 53.5]);
    expect(await totals('material.difference')).toMatchObject([{ day: '2026-11-03', productId: USER, quantity: 3.5 }]);
    await repo(ProductionReceipt).update(r.id, { status: 'voided' as any });
    await facts.refresh();
    expect((await totals('material.used')).filter((x: any) => x.quantity)).toEqual([]);
  });

  it('keeps each trip for good: distance, standing still, traffic, weight, and when it left', async () => {
    const s = await trip();
    // 2 km, ten minutes at a standstill, 2 km.
    for (const [at, lat] of [['23:35', 6.5], ['23:40', 6.51], ['23:45', 6.52], ['23:50', 6.52], ['23:55', 6.5201]] as const) await seen(s, `2026-11-02T${at}:00Z`, lat);
    await seen(s, '2026-11-03T00:00:00Z', 6.54);
    await seen(s, '2026-11-03T02:00:00Z', 6.9); // after the delivery: not part of it
    await repo(ShipmentArrival).save({ shipmentId: s.id, tenantId: T, arrivesAt: s.deliveredAt, kmLeft: 1, trafficMinutes: 0, source: 'traffic', checkedAt: s.deliveredAt, firstArrivesAt: new Date('2026-11-03T00:15:00Z'), firstCheckedAt: new Date('2026-11-02T23:32:00Z'), mostTrafficMinutes: 12 });
    await facts.refresh();
    const [t] = await repo(TripFact).find();
    expect(t).toMatchObject({ outcome: 'delivered', day: '2026-11-03', weekday: 2, hour: 0, minutes: 60, expectedMinutes: 45, onTime: true, area: 'Ikeja', partnerId: CUSTOMER, vehicleType: 'truck', stillMinutes: 10, trafficMinutes: 12, units: 13, weightKg: 410 });
    expect(t.km).toBeCloseTo(4.45, 1);
    expect(t.path).toHaveLength(6);
    expect(await totals('trips')).toMatchObject([{ day: '2026-11-03', driverId: DRIVER, count: 1, quantity: 13 }]);

    // The positions are gone and somebody corrects the shipment: what they taught stays.
    await repo(VehicleTrail).createQueryBuilder().delete().execute();
    await repo(ShipmentArrival).createQueryBuilder().delete().execute();
    await repo(Shipment).update(s.id, { onTime: false });
    await facts.refresh();
    const [later] = await repo(TripFact).find();
    expect(later).toMatchObject({ onTime: false, km: t.km, path: t.path, expectedMinutes: 45, trafficMinutes: 12 });
    expect(await totals('trips')).toEqual([]);
    expect(await totals('trips.late')).toMatchObject([{ count: 1 }]);
  });

  it('on a route, every kilometre belongs to one stop only', async () => {
    const route = { routeId: USER, vehicleId: (await vehicle()).id };
    const first = await trip({ ...route, deliveredAt: new Date('2026-11-02T23:45:00Z') }), second = await trip(route);
    for (const [at, lat] of [['23:35', 6.5], ['23:40', 6.51], ['23:45', 6.52], ['23:50', 6.53], ['23:55', 6.54]] as const) await seen(first, `2026-11-02T${at}:00Z`, lat);
    await facts.refresh();
    const km = async (s: any) => (await repo(TripFact).findOneBy({ shipmentId: s.id })).km;
    expect(await km(first)).toBeCloseTo(2.22, 1);
    expect(await km(second)).toBeCloseTo(2.22, 1);
  });

  it('a failed trip ends when it failed, and one without positions has no distance', async () => {
    const s = await trip({ status: 'returned', deliveredAt: null, onTime: null });
    await repo(ShipmentEvent).insert({ tenantId: T, shipmentId: s.id, fromStatus: 'in_transit', toStatus: 'delivery_failed', actorType: 'user', actorId: USER, occurredAt: new Date('2026-11-03T01:00:00Z') });
    await trip({ status: 'in_transit', deliveredAt: null });
    await facts.refresh();
    expect(await repo(TripFact).find()).toMatchObject([{ outcome: 'failed', minutes: 90, km: null, stillMinutes: null, path: null }]);
  });

  it('learns how fast each stretch of road is, once, and only from moving', async () => {
    const [a, b] = [await trip(), await trip()];
    await seen(a, '2026-11-02T07:00:00Z', 6.501);
    await seen(a, '2026-11-02T07:02:00Z', 6.509); // 0.89 km in 2 minutes
    await seen(b, '2026-11-02T07:00:00Z', 6.501);
    await seen(b, '2026-11-02T07:04:00Z', 6.509); // the same in 4
    await seen(b, '2026-11-02T07:09:00Z', 6.509); // parked
    await seen(b, '2026-11-02T08:30:00Z', 6.7); // too long ago to say anything
    await facts.refresh();
    await facts.refresh();
    const rows = await repo(RoadSpeed).find();
    expect(rows).toMatchObject([{ tenantId: T, lat: 650, lng: 335, month: '2026-11-01', weekday: 1, hour: 8, passes: 2, minutes: 6 }]);
    expect(rows[0].km).toBeCloseTo(1.78, 1);
  });

  it('what reached the customer, what was short, and what was written off', async () => {
    const goods = async (extra: object, delivered: number | null) => {
      const o = await order(1000), [line] = await repo(OrderLine).find({ where: { orderId: o.id } });
      const s = await repo(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: BRANCH, sourceType: 'order', orderId: o.id, driverId: DRIVER, destinationAddress: {}, status: 'delivered', deliveredAt: new Date('2026-11-03T00:30:00Z'), ...extra });
      await repo(ShipmentLine).save({ tenantId: T, shipmentId: s.id, orderLineId: line.id, lineNumber: 1, productId: P1, quantityPlanned: 10, quantityLoaded: 10, quantityDelivered: delivered });
      return s;
    };
    await goods({}, 8);
    await goods({}, 10);
    await goods({ status: 'in_transit', deliveredAt: null }, null);
    await goods({ status: 'returned', deliveredAt: null, returnLocationId: BRANCH }, null); // back in stock
    const lost = await goods({ status: 'returned', deliveredAt: null }, null);
    await repo(ShipmentEvent).insert({ tenantId: T, shipmentId: lost.id, fromStatus: 'delivery_failed', toStatus: 'returned', actorType: 'user', actorId: USER, occurredAt: new Date('2026-11-05T10:00:00Z') });
    await facts.refresh();
    expect(await totals('goods.delivered')).toMatchObject([{ day: '2026-11-03', productId: P1, partnerId: CUSTOMER, driverId: DRIVER, count: 2, quantity: 18 }]);
    expect(await totals('goods.short')).toMatchObject([{ day: '2026-11-03', count: 1, quantity: 2 }]);
    expect(await totals('goods.written_off')).toMatchObject([{ day: '2026-11-05', count: 1, quantity: 10 }]);
  });

  it('what came in and what was lost, sorted as goods matching does it; a voided record takes its goods off again', async () => {
    const damage = await repo(StockAdjustment).save({ tenantId: T, number: 'ADJ-1', locationId: BRANCH, branchId: BRANCH, type: AdjustmentType.DAMAGE });
    const move = (type: string, quantity: number, reasonCode: string | null = null, sourceType = 'test', sourceId = USER) => repo(StockMovement).insert({ tenantId: T, productId: P1, locationId: BRANCH, branchId: BRANCH, type, quantity, reasonCode, sourceType, sourceId, occurredAt: new Date('2026-11-02T10:00:00Z'), createdBy: USER });
    await move('production', 100, null, 'production_receipt'); await move('reversal', -40, null, 'production_receipt'); await move('reversal', 7, null, 'production_receipt'); // the 7 are materials coming back
    await move('receipt', 50, null, 'goods_receipt'); await move('reversal', -50, null, 'goods_receipt');
    await move('adjustment', -4, 'Fell off the truck', 'stock_adjustment', damage.id); await move('adjustment', -3, 'Theft or loss', 'stock_adjustment', damage.id);
    await move('adjustment', -2, 'Expired'); await move('adjustment', 5, 'Found'); await move('transit_loss', -6, null, 'transfer');
    await facts.refresh();
    const sum = async (kind: string) => (await totals(kind)).reduce((t: any, r: any) => ({ ...t, [r.reason ?? '-']: r.quantity }), {});
    expect(await sum('flow.made')).toEqual({ '-': 60 });
    expect(await sum('flow.bought')).toEqual({ '-': 0 });
    expect(await sum('flow.damaged')).toEqual({ 'Fell off the truck': 4, Expired: 2 });
    expect(await sum('flow.missing')).toEqual({ 'Theft or loss': 3, 'Lost on a transfer': 6 });
    expect(await sum('flow.found')).toEqual({ Found: 5 });
  });

  it('one part that fails leaves the others right', async () => {
    await order(1000);
    const broken = jest.spyOn(facts, 'trips').mockRejectedValueOnce(new Error('no'));
    await expect(facts.refresh()).rejects.toThrow('trips');
    broken.mockRestore();
    expect(await totals('orders')).toHaveLength(1);
  });
});
