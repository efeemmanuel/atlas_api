/** A client's own page, what they send, and the office's answer; and a pasted list. Against a real Postgres database (atlas_test_client_links). */
import { randomUUID } from 'crypto';
import { KnownPlace } from '../shipments/known-place.entity';
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { ShipmentArrival } from '../tracking/position.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { todayIn } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { CASH_ENTITIES } from '../cash/cash.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { Partner } from '../partners/entities/partner.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { ClientLink, DeliveryRequest } from './client-link.entity';
import { ClientLinksService } from './client-links.service';

jest.setTimeout(60_000);
const T = randomUUID(), OTHER = randomUUID();
const code = (c: string) => ({ response: { code: c } });
const today = todayIn('Africa/Lagos');
const user = { userId: randomUUID(), tenantId: T, email: 'amaka@example.com' }, stranger = { ...user, tenantId: OTHER };

describe("A client's own page (real database)", () => {
  let db: DataSource, links: ClientLinksService, shipments: ShipmentsService, IKEJA: string, LEKKI: string, ngozi: string, tolu: string, amaka: string;
  const told: any[] = [];
  const repo = (e: any) => db.getRepository<any>(e);
  const tokenOf = async (id = ngozi) => (await links.link(user, id)).url.split('/s/')[1];
  const want = (more: object = {}) => ({ receiverName: 'Tunde Ade', receiverPhone: '0803 111 2222', address: { line1: '4 Admiralty Way', city: 'Lekki' }, items: [{ description: 'Shoes', quantity: 1 }], ...more }) as any;
  const waiting = async () => (await links.waiting(T, undefined, 'all')).data;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_client_links', [ShipmentArrival, KnownPlace, ClientLink, DeliveryRequest, Tenant, SalesInvoice, SalesInvoiceLine, ...CASH_ENTITIES, ...ROAD_ENTITIES, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, Driver, Vehicle, Partner, Branch, OrganisationSettings, TenantSequence, User, Role, RoleAssignment]);
    for (const id of [T, OTHER]) {
      await repo(Tenant).save({ id, name: 'Horizon Dispatch', slug: id, status: 'active', country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: id, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', settings: {} });
    }
    IKEJA = (await repo(Branch).save({ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active', isDefault: true })).id;
    LEKKI = (await repo(Branch).save({ tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' })).id;
    ngozi = (await repo(Partner).save({ tenantId: T, code: 'C1', name: 'Ngozi Shoes', status: 'active' })).id;
    tolu = (await repo(Partner).save({ tenantId: T, code: 'C2', name: 'Mama Tolu Cakes', status: 'active', branchId: LEKKI })).id;
    amaka = (await repo(User).save({ tenantId: T, fullName: 'Amaka Eze', email: 'amaka@example.com', passwordHash: 'x', status: 'active' })).id;
    const role = await repo(Role).save({ tenantId: T, name: 'Owner', isSystem: true, permissions: [] });
    await repo(RoleAssignment).save({ tenantId: T, userId: amaka, roleId: role.id, scopeType: 'tenant', branchIds: [] });
    const settings: any = { getOperational: async () => ({ proofOfDeliveryRequired: false }), getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const audit: any = { record: async () => undefined }, notices: any = { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) };
    const crew: any = {};
    shipments = new ShipmentsService(db, repo(Shipment), repo(ShipmentLine), repo(ShipmentEvent), repo(ShipmentReason), crew, crew, settings, new SequencesService(db), audit, notices);
    links = new ClientLinksService(db, { get: () => 'https://atlas.example.com/' } as any, shipments, { pageForSender: async (id: string) => ({ id }) } as any, settings, notices, audit);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query('TRUNCATE client_links, delivery_requests, shipments, shipment_lines, shipment_events, cash_collections, sales_invoices, sales_invoice_lines');
    await db.query(`UPDATE tenants SET status = 'active'; UPDATE partners SET status = 'active'`);
    told.length = 0;
  });

  it('keeps one address, until it is renewed or closed', async () => {
    const first = await links.link(user, ngozi);
    expect(first.url).toMatch(/^https:\/\/atlas\.example\.com\/s\/[\w-]{32}$/);
    expect(await links.link(user, ngozi)).toEqual(first);
    const old = first.url.split('/s/')[1], next = (await links.renew(user, ngozi)).url.split('/s/')[1];
    await expect(links.page(old)).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
    expect(await links.page(next)).toMatchObject({ client: 'Ngozi Shoes', business: { name: 'Horizon Dispatch' }, usual: { feeFrom: 'paid', pickup: null } });
    await links.close(user, ngozi);
    await expect(links.page(next)).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
    await expect(links.link(stranger, ngozi)).rejects.toMatchObject(code('CLIENT_NOT_FOUND'));
    await expect(links.close(stranger, ngozi)).rejects.toMatchObject(code('CLIENT_NOT_FOUND'));
  });

  it('closes with the client, and with the business', async () => {
    const token = await tokenOf();
    await repo(Partner).update(ngozi, { status: 'inactive' });
    await expect(links.page(token)).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
    await repo(Partner).update(ngozi, { status: 'active' });
    await repo(Tenant).update(T, { status: 'suspended' });
    await expect(links.ask(token, [want()])).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
    await expect(links.page("x' OR true --")).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
  });

  it('goes from what they typed to a delivery with a price', async () => {
    const token = await tokenOf();
    const page = await links.ask(token, [want({ feeFrom: 'receiver', collectGoods: 20000, deliverOn: today }), want({ receiverName: 'Bisi Ola' })]);
    expect(page.requests).toHaveLength(2);
    expect(told).toEqual([expect.objectContaining({ ids: [amaka], title: 'Ngozi Shoes sent 2 deliveries', href: '/today/requests' })]);
    const rows = await waiting(), tunde = rows.find((r: any) => r.details.receiverName === 'Tunde Ade');
    expect(tunde).toMatchObject({ client: 'Ngozi Shoes', branchId: IKEJA, details: { receiverPhone: '+2348031112222', feeFrom: 'receiver' } });
    // The receiver pays, so a price is needed first; nothing is half done.
    await expect(links.accept(user, { ids: [tunde.id], branchId: IKEJA }, 'all')).rejects.toMatchObject(code('CASH_FEE_NEEDED'));
    expect([await repo(Shipment).count(), (await waiting()).length]).toEqual([0, 2]);
    await links.accept(user, { ids: [tunde.id], branchId: IKEJA, charge: 2500 }, 'all');
    const [s] = await repo(Shipment).find();
    expect(s).toMatchObject({ status: 'draft', customerPartnerId: ngozi, collectGoods: 20000, charge: 2500, feeFrom: 'receiver', expectedDeliveryTo: today });
    const bisi = (await waiting())[0];
    await links.accept(user, { ids: [bisi.id], branchId: LEKKI, charge: 3000, feeFrom: 'client' }, 'all');
    expect(await repo(Shipment).findOneBy({ receiverName: 'Bisi Ola' })).toMatchObject({ charge: 3000, feeFrom: 'client', branchId: LEKKI });
    expect(await waiting()).toEqual([]);
    const after = await links.page(token);
    expect(after.requests).toEqual([]);
    expect(after.deliveries.map((d: any) => d.receiver).sort()).toEqual(['Bisi Ola', 'Tunde Ade']);
    expect(after.usual.feeFrom).toBe('client');
    await expect(links.accept(user, { ids: [bisi.id], branchId: LEKKI }, 'all')).rejects.toMatchObject(code('REQUEST_DECIDED'));
  });

  it('accepts all of them or none, and names the one that is wrong', async () => {
    const token = await tokenOf();
    await links.ask(token, [want({ collectGoods: 20000, feeFrom: 'goods' }), want({ receiverName: 'Bisi Ola', collectGoods: 1000, feeFrom: 'goods' })]);
    const ids = (await waiting()).map((r: any) => r.id);
    await expect(links.accept(user, { ids, branchId: IKEJA, charge: 3000 }, 'all')).rejects.toMatchObject({ response: { code: 'ROW_WRONG', message: expect.stringMatching(/Bisi Ola/) } });
    expect([await repo(Shipment).count(), (await waiting()).length]).toEqual([0, 2]);
  });

  it('says at once what is wrong with what they typed', async () => {
    const token = await tokenOf();
    await expect(links.ask(token, [want({ receiverPhone: '12' })])).rejects.toMatchObject({ response: { code: expect.stringMatching(/PHONE/) } });
    await expect(links.ask(token, [want(), want({ receiverName: 'Bisi Ola', receiverPhone: '12' })])).rejects.toMatchObject({ response: { message: expect.stringMatching(/^Delivery 2, Bisi Ola: /) } });
    await expect(links.ask(token, [want({ deliverOn: '2020-01-01' })])).rejects.toMatchObject(code('DAY_PAST'));
    await expect(links.ask(token, [want({ feeFrom: 'goods' })])).rejects.toMatchObject(code('CASH_GOODS_NEEDED'));
    expect(await waiting()).toEqual([]);
    for (let i = 0; i < 4; i++) await links.ask(token, Array.from({ length: 25 }, () => want()));
    await expect(links.ask(token, [want()])).rejects.toMatchObject(code('TOO_MANY_REQUESTS'));
  });

  it('is refused with a reason, or taken back', async () => {
    const token = await tokenOf();
    await links.ask(token, [want(), want({ receiverName: 'Bisi Ola' })]);
    const [a, b] = await waiting();
    await links.refuse(user, a.id, 'We do not go there', 'all');
    expect((await links.page(token)).requests).toEqual(expect.arrayContaining([expect.objectContaining({ id: a.id, status: 'refused', reason: 'We do not go there' })]));
    await expect(links.withdraw(token, a.id)).rejects.toMatchObject(code('REQUEST_DECIDED'));
    await expect(links.withdraw(await tokenOf(tolu), b.id)).rejects.toMatchObject(code('REQUEST_DECIDED'));
    await links.withdraw(token, b.id);
    await expect(links.accept(user, { ids: [b.id], branchId: IKEJA }, 'all')).rejects.toMatchObject(code('REQUEST_DECIDED'));
  });

  it('shows only their own: other clients, branches and businesses stay out', async () => {
    const mine = await tokenOf(), hers = await tokenOf(tolu);
    await links.ask(hers, [want()]);
    const [r] = await waiting();
    expect(r.branchId).toBe(LEKKI);
    expect((await links.waiting(T, undefined, [IKEJA])).data).toEqual([]);
    expect((await links.waiting(OTHER, undefined, 'all')).data).toEqual([]);
    await expect(links.accept(user, { ids: [r.id], branchId: IKEJA }, [IKEJA])).rejects.toMatchObject(code('REQUEST_NOT_FOUND'));
    await expect(links.accept(stranger, { ids: [r.id], branchId: LEKKI }, 'all')).rejects.toMatchObject(code('BRANCH_NOT_ALLOWED'));
    await expect(links.refuse(stranger, r.id, 'x', 'all')).rejects.toMatchObject(code('REQUEST_NOT_FOUND'));
    const { deliveries: [d] } = await links.accept(user, { ids: [r.id], branchId: LEKKI }, 'all');
    expect((await links.page(mine)).deliveries).toEqual([]);
    expect(await links.follow(hers, d.id)).toEqual({ id: d.id });
    await expect(links.follow(mine, d.id)).rejects.toMatchObject(code('REQUEST_NOT_FOUND'));
  });

  it('adds up what they owe, and what is theirs', async () => {
    const token = await tokenOf();
    const make = async (feeFrom: string) => {
      const s = await shipments.createDirect(user, { ...want(), branchId: IKEJA, customerId: ngozi, charge: 3000, feeFrom });
      await repo(Shipment).update(s.id, { status: 'delivered', deliveredAt: new Date() });
      return s;
    };
    for (const from of ['client', 'paid', 'receiver']) await make(from);
    await repo(SalesInvoice).save({ tenantId: T, number: 'INV-1', branchId: IKEJA, customerPartnerId: ngozi, billTo: { name: 'x', address: '', taxId: null }, issuedOn: '2026-01-01', dueOn: '2026-01-10', currency: 'NGN', subtotal: 5000, tax: 0, total: 5000, paid: 1000, createdBy: user.userId });
    const cash = (status: string, forClient: number) => db.query(
      `INSERT INTO cash_collections (tenant_id, shipment_id, branch_id, customer_partner_id, currency, expected, collected, method, fee_from, fee_kept, for_client, status) VALUES ($1, $2, $3, $4, 'NGN', $5, $5, 'cash', 'client', 0, $5, $6)`, [T, randomUUID(), IKEJA, ngozi, forClient, status]);
    await cash('office', 20000); await cash('driver', 7000);
    // Only the one they pay later is still to be billed: paid already and paid at the door are not.
    expect(await links.page(token)).toMatchObject({ owes: { total: 7000, notBilled: { amount: 3000, count: 1 }, invoices: [{ number: 'INV-1', left: 4000, late: true }] }, collected: { ready: 20000, coming: 7000 } });
  });

  it('saves a pasted list whole, or not at all', async () => {
    const list = { branchId: IKEJA, customerId: ngozi, feeFrom: 'client', deliverOn: today, pickup: { line1: '9 Broad Street' } } as any;
    await expect(shipments.createMany(user, { ...list, deliveries: [want({ charge: 3000 }), want({ receiverName: 'Bisi Ola', receiverPhone: '77' })] })).rejects.toMatchObject({ response: { message: expect.stringMatching(/^Delivery 2, Bisi Ola: /) } });
    expect(await repo(Shipment).count()).toBe(0);
    expect(await shipments.createMany(user, { ...list, deliveries: [want({ charge: 3000 }), want({ receiverName: 'Bisi Ola' })] })).toMatchObject({ count: 2 });
    expect(await repo(Shipment).findOneBy({ receiverName: 'Tunde Ade' })).toMatchObject({ feeFrom: 'client', pickupAddress: { line1: '9 Broad Street' }, expectedDeliveryTo: today });
    expect(await shipments.usual(T, ngozi)).toMatchObject({ feeFrom: 'client', pickup: { line1: '9 Broad Street' } });
    await expect(shipments.createMany(user, { ...list, deliveries: [want()] }, [LEKKI])).rejects.toMatchObject(code('BRANCH_NOT_ALLOWED'));
  });
});
