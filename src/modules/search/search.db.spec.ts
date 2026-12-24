/** Search tests against a real Postgres database (separate atlas_test_search). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { SalesInvoice } from '../invoices/invoice.entity';
import { Route } from '../routes/route.entity';
import { User } from '../auth/entities/user.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { GoodsReceipt } from '../inventory/entities/documents.entity';
import { Location } from '../locations/entities/location.entity';
import { Order } from '../orders/order.entity';
import { Partner } from '../partners/entities/partner.entity';
import { ProcessRun } from '../processes/process.entity';
import { ProductionReceipt } from '../production/production-receipt.entity';
import { Product } from '../products/entities/product.entity';
import { TenantModule } from '../settings/entities/tenant-module.entity';
import { Shipment } from '../shipments/shipment.entity';
import { Transfer } from '../transfers/transfer.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { PER_KIND, SearchService } from './search.service';

const T = '00000000-0000-4000-8000-0000000000aa';
const OTHER = '00000000-0000-4000-8000-0000000000ab';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const X = '00000000-0000-4000-8000-000000000101';
const user = { tenantId: T, userId: X } as any;

describe('Search (real database)', () => {
  let db: DataSource;
  let granted: Map<string, 'all' | string[]>;
  let service: SearchService;
  const all = (...keys: string[]) => new Map(keys.map((k) => [k, 'all' as const]));
  const find = async (q: string) => (await service.search(user, q)).data.map((h) => `${h.type}:${h.title}`);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_search', [TenantModule, User, Driver, GoodsReceipt, Location, Order, Partner, ProcessRun, ProductionReceipt, Product, Shipment, SalesInvoice, Route, Transfer, Vehicle]);
    service = new SearchService(db, { getAccess: async () => granted } as any);
    for (const key of ['orders', 'customers', 'products', 'locations', 'inventory', 'production', 'transfers', 'shipments', 'fleet']) {
      await db.query(`INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES ($1, $2, true)`, [T, key]);
    }
    const order = (tenantId: string, n: number, branchId: string) =>
      ({ tenantId, number: `ORD-0000${n}`, branchId, customerPartnerId: X, deliveryAddress: {}, orderDate: '2026-12-01', currency: 'NGN', customerReference: n === 2 ? 'PO_77' : null }) as any;
    await db.getRepository(Order).save([...[1, 2, 3, 4, 5, 6, 7].map((n) => order(T, n, n === 7 ? ABJ : LAG)), order(OTHER, 8, LAG)]);
    await db.getRepository(Partner).save([
      { tenantId: T, code: 'CUS-1', name: 'Mama Ngozi Stores', isCustomer: true, isSupplier: true, phone: '+2348030000001' },
      { tenantId: T, code: 'SUP-1', name: 'Ngozi Farms', isCustomer: false, isSupplier: true },
    ] as any);
    await db.getRepository(Transfer).save({ tenantId: T, number: 'TRF-00001', sourceLocationId: X, destinationLocationId: X, sourceBranchId: LAG, destinationBranchId: ABJ } as any);
  }, 30_000);
  afterAll(() => db.destroy());

  it('finds by number, phone and reference, and treats % and _ as plain text', async () => {
    granted = all('orders.view', 'partners.view');
    expect(await find('ord-00003')).toEqual(['order:ORD-00003']);
    expect(await find('0803 000')).toEqual(['customer:Mama Ngozi Stores']);
    expect(await find('po_7')).toEqual(['order:ORD-00002']);
    expect(await find('%%')).toEqual([]);
  });

  it('gives at most a few of each kind and never another business’s records', async () => {
    granted = all('orders.view');
    expect(await find('ORD')).toHaveLength(PER_KIND);
    expect(await find('ORD-00008')).toEqual([]);
  });

  it('leaves out kinds without the permission or with the module off', async () => {
    granted = all('orders.view');
    expect(await find('ngozi')).toEqual([]);
    granted = all('partners.view'); // the suppliers module is off
    expect(await find('ngozi')).toEqual(['customer:Mama Ngozi Stores']);
    granted = new Map();
    expect(await find('ngozi')).toEqual([]);
  });

  it('keeps to the person’s branches; a transfer shows at both ends', async () => {
    granted = new Map([['orders.view', [ABJ]], ['transfers.view', [ABJ]]]);
    expect(await find('0000')).toEqual(['order:ORD-00007', 'transfer:TRF-00001']);
  });

  it('every kind runs together', async () => {
    granted = all('orders.view', 'shipments.view', 'transfers.view', 'partners.view', 'products.view', 'locations.view', 'vehicles.view', 'drivers.view', 'inventory.view', 'production.view', 'employees.view');
    expect((await find('00001')).sort()).toEqual(['customer:Mama Ngozi Stores', 'order:ORD-00001', 'transfer:TRF-00001']);
  });
});
