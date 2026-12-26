/** Search tests against a real Postgres database (separate atlas_test_search). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { User } from '../auth/entities/user.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { SalesInvoice } from '../invoices/invoice.entity';
import { Partner } from '../partners/entities/partner.entity';
import { Route } from '../routes/route.entity';
import { Shipment } from '../shipments/shipment.entity';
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
  const find = async (q: string, as = user) => (await service.search(as, q)).data.map((h) => `${h.type}:${h.title}`);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_search', [User, Driver, Partner, Shipment, SalesInvoice, Route, Vehicle]);
    service = new SearchService(db, { getAccess: async () => granted } as any);
    const delivery = (tenantId: string, n: number, branchId: string) => ({ tenantId, number: `SHP-0000${n}`, branchId, providerReference: n === 2 ? 'PO_77' : null }) as any;
    await db.getRepository(Shipment).save([...[1, 2, 3, 4, 5, 6, 7].map((n) => delivery(T, n, n === 7 ? ABJ : LAG)), delivery(OTHER, 8, LAG), { ...delivery(T, 0, LAG), number: 'DEL-00019' }]);
    await db.getRepository(Partner).save([{ tenantId: T, code: 'CUS-1', name: 'Mama Ngozi Stores', phone: '+2348030000001' }] as any);
  }, 30_000);
  afterAll(() => db.destroy());

  it('finds by number, phone and reference, and treats % and _ as plain text', async () => {
    granted = all('shipments.view', 'partners.view');
    expect(await find('shp-00003')).toEqual(['shipment:SHP-00003']);
    expect(await find('del-00019')).toEqual(['shipment:DEL-00019']); // the new name, and the old one above
    expect(await find('19')).toEqual(['shipment:DEL-00019']);
    expect(await find('0803 000')).toEqual(['customer:Mama Ngozi Stores']);
    expect(await find('po_7')).toEqual(['shipment:SHP-00002']);
    expect(await find('%%')).toEqual([]);
    expect(await find('0803 000', { ...user, hidden: ['customers'] })).toEqual([]); // a hidden phone can't be guessed
  });

  it('gives at most a few of each kind and never another business’s records', async () => {
    granted = all('shipments.view');
    expect(await find('0000')).toHaveLength(PER_KIND);
    expect(await find('SHP-00008')).toEqual([]);
  });

  it('leaves out kinds without the permission', async () => {
    granted = all('shipments.view');
    expect(await find('ngozi')).toEqual([]);
    granted = new Map();
    expect(await find('0000')).toEqual([]);
  });

  it('keeps to the person’s branches', async () => {
    granted = new Map([['shipments.view', [ABJ]]]);
    expect(await find('0000')).toEqual(['shipment:SHP-00007']);
  });

  it('every kind runs together', async () => {
    granted = all('invoices.view', 'shipments.view', 'partners.view', 'fleet.view', 'employees.view');
    expect((await find('00001')).sort()).toEqual(['customer:Mama Ngozi Stores', 'shipment:SHP-00001']);
  });
});
