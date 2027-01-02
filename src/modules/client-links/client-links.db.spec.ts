/** A client's own page, what they send, and the office's answer; and a pasted list. Against a real Postgres database (atlas_test_client_links). */
import { randomUUID } from 'crypto';
import { KnownPlace } from '../shipments/known-place.entity';
import { DataSource } from 'typeorm';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { ShipmentArrival, VehiclePosition } from '../tracking/position.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { todayIn } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { CASH_ENTITIES } from '../cash/cash.entity';
import { cashStillOpen, stillOpen } from '../cash/still-open';
import { Driver } from '../drivers/entities/driver.entity';
import { SalesInvoice, SalesInvoiceLine } from '../invoices/invoice.entity';
import { Partner } from '../partners/entities/partner.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { SettingsService } from '../settings/settings.service';
import { FailedVisit, Shipment, ShipmentEvent, ShipmentLine, ShipmentReason } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { DeliveryUpdatesService } from '../delivery-updates/delivery-updates.service';
import { TrackingLink } from '../delivery-updates/delivery-update.entity';
import { ClientAccessService } from './client-access';
import { clientDay } from './client-day';
import { CLIENT_LINK_ENTITIES, DeliveryRequest } from './client-link.entity';
import { ClientLinksService } from './client-links.service';

jest.setTimeout(60_000);
const T = randomUUID(), OTHER = randomUUID();
const code = (c: string) => ({ response: { code: c } });
const today = todayIn('Africa/Lagos');
const user = { userId: randomUUID(), tenantId: T, email: 'amaka@example.com' }, stranger = { ...user, tenantId: OTHER };

describe("A client's own page (real database)", () => {
  let db: DataSource, links: ClientLinksService, access: ClientAccessService, shipments: ShipmentsService, IKEJA: string, LEKKI: string, ngozi: string, tolu: string, amaka: string;
  const told: any[] = [], out: { by: string; to: string; code: string }[] = [];
  /** Signed in with the code, as the browser would send it. */
  const signIn = async (token: string, phone = '0803 111 0000') => {
    await access.askCode(token, phone);
    return (await access.enter(token, out.at(-1)!.code)).session;
  };
  const page = async (token: string, session?: string) => (await links.page(token, session)) as any;
  const repo = (e: any) => db.getRepository<any>(e);
  const tokenOf = async (id = ngozi) => (await access.link(user, id)).url.split('/s/')[1];
  const want = (more: object = {}) => ({ receiverName: 'Tunde Ade', receiverPhone: '0803 111 2222', address: { line1: '4 Admiralty Way', city: 'Lekki' }, items: [{ description: 'Shoes', quantity: 1 }], ...more }) as any;
  const waiting = async () => (await links.waiting(T, undefined, 'all')).data;

  beforeAll(async () => {
    db = await openTestDb('atlas_test_client_links', [ShipmentArrival, KnownPlace, ...CLIENT_LINK_ENTITIES, TrackingLink, CustodyRecord, FailedVisit, VehiclePosition, DeliveryRequest, Tenant, SalesInvoice, SalesInvoiceLine, ...CASH_ENTITIES, ...ROAD_ENTITIES, Shipment, ShipmentLine, ShipmentEvent, ShipmentReason, Driver, Vehicle, Partner, Branch, OrganisationSettings, TenantSequence, User, Role, RoleAssignment]);
    for (const id of [T, OTHER]) {
      await repo(Tenant).save({ id, name: 'Horizon Dispatch', slug: id, status: 'active', country: 'NG' });
      await repo(OrganisationSettings).save({ tenantId: id, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', settings: {} });
    }
    IKEJA = (await repo(Branch).save({ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active', isDefault: true })).id;
    LEKKI = (await repo(Branch).save({ tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' })).id;
    ngozi = (await repo(Partner).save({ tenantId: T, code: 'C1', name: 'Ngozi Shoes', status: 'active', phone: '+2348031110000', email: 'ngozi@example.com' })).id;
    tolu = (await repo(Partner).save({ tenantId: T, code: 'C2', name: 'Mama Tolu Cakes', status: 'active', branchId: LEKKI })).id;
    amaka = (await repo(User).save({ tenantId: T, fullName: 'Amaka Eze', email: 'amaka@example.com', passwordHash: 'x', status: 'active' })).id;
    const role = await repo(Role).save({ tenantId: T, name: 'Owner', isSystem: true, permissions: [] });
    await repo(RoleAssignment).save({ tenantId: T, userId: amaka, roleId: role.id, scopeType: 'tenant', branchIds: [] });
    const settings: any = { assertFields: async () => {}, getOperational: async () => ({ proofOfDeliveryRequired: false }), getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const audit: any = { record: async () => undefined }, notices: any = { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) };
    const crew: any = {};
    shipments = new ShipmentsService(db, repo(Shipment), repo(ShipmentLine), repo(ShipmentEvent), repo(ShipmentReason), crew, crew, settings, new SequencesService(db), audit, notices);
const config: any = { get: (k: string) => (k === 'WEB_APP_URL' ? 'https://atlas.example.com/' : undefined) };
    const messaging: any = { email: async (_t: string, to: string, subject: string) => (out.push({ by: 'email', to, code: /\d{6}/.exec(subject)![0] }), { sent: true }), sms: async (_t: string, to: string, body: string) => (out.push({ by: 'sms', to, code: /\d{6}/.exec(body)![0] }), { sent: true }) };
    access = new ClientAccessService(db, config, settings, messaging, audit);
    const updates = new DeliveryUpdatesService(db, messaging, audit, config, {} as any, { placeName: async () => 'Ojota' } as any);
    links = new ClientLinksService(db, access, shipments, updates, settings, notices, audit);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query('TRUNCATE client_links, client_days, client_sessions, tracking_links, custody_records, failed_visits, road_events, delivery_requests, shipments, shipment_lines, shipment_events, cash_collections, sales_invoices, sales_invoice_lines');
    await db.query(`UPDATE tenants SET status = 'active'; UPDATE partners SET status = 'active'`);
    told.length = out.length = 0;
  });

  it('keeps one address a day, until it is renewed or the client is cut off', async () => {
    const first = await access.link(user, ngozi), closed = code('CLIENT_PAGE_CLOSED');
    expect(first.url).toMatch(/^https:\/\/atlas\.example\.com\/s\/[\w-]{32}$/);
    expect(await access.link(user, ngozi)).toEqual(first);
    const old = first.url.split('/s/')[1], next = (await access.renew(user, ngozi)).url.split('/s/')[1];
    await expect(page(old)).rejects.toMatchObject(closed);
    expect(await page(next)).toMatchObject({ client: 'Ngozi Shoes', signed: false, money: null, business: { name: 'Horizon Dispatch' }, usual: { feeFrom: 'paid', pickup: null } });
    await access.close(user, ngozi);
    await expect(page(next)).rejects.toMatchObject(closed);
    await expect(access.askCode(next, '0803 111 0000')).rejects.toMatchObject(closed);
    // The office gives it again.
    expect(await page(await tokenOf())).toMatchObject({ client: 'Ngozi Shoes' });
    // One who never had a page can be cut off too, and messages don't make one.
    await access.close(user, tolu);
    expect(await clientDay(db, 'x', T, tolu)).toEqual({ url: null, openUntil: null });
    await expect(access.link(stranger, ngozi)).rejects.toMatchObject(code('CLIENT_NOT_FOUND'));
    await expect(access.close(stranger, ngozi)).rejects.toMatchObject(code('CLIENT_NOT_FOUND'));
  });

  it('asks who they are after 24 hours: phone number, then a code by email', async () => {
    const token = await tokenOf();
    await db.query(`UPDATE client_days SET open_until = now() - interval '1 minute'`);
    expect(await page(token)).toEqual({ signIn: true, business: expect.objectContaining({ name: 'Horizon Dispatch' }) });
    await expect(links.ask(token, [want()])).rejects.toMatchObject(code('CLIENT_SIGN_IN'));
    await expect(links.file(token, {})).rejects.toMatchObject(code('CLIENT_SIGN_IN'));
    // A wrong number gets the same answer, and no code.
    const said = await access.askCode(token, '0809 999 9999');
    expect(out).toEqual([]);
    expect(await access.askCode(token, '0803 111 0000')).toEqual(said);
    expect(out).toEqual([{ by: 'email', to: 'ngozi@example.com', code: expect.stringMatching(/^\d{6}$/) }]);
    await access.askCode(token, '0803 111 0000'); // again at once: nothing goes out
    expect(out).toHaveLength(1);
    const right = out[0].code, wrong = right === '111111' ? '222222' : '111111';
    await expect(access.enter(token, wrong)).rejects.toMatchObject({ response: { message: 'That code is wrong. 4 tries left.' } });
    const { session, page: front } = await access.enter(token, right);
    await expect(access.enter(token, right)).rejects.toMatchObject(code('CODE_OVER')); // once
    expect(await page(token, `${'x'.repeat(32)}.${session}`)).toMatchObject({ signed: true, openUntil: null, money: { owes: { total: 0 } } });
    expect(await page(front, session)).toMatchObject({ signed: true });
    expect(await page(front)).toMatchObject({ signIn: true }); // the address that stays never opens by itself
    // Somebody else's sign-in opens nothing here.
    const hers = await tokenOf(tolu);
    expect(await page(hers, session)).toMatchObject({ signed: false, client: 'Mama Tolu Cakes' });
    await access.leave(token, session);
    expect(await page(token, session)).toMatchObject({ signIn: true });
  });

  it('five wrong codes at once are the end of it, and by SMS when there is no email', async () => {
    const token = await tokenOf();
    await repo(Partner).update(ngozi, { email: null });
    await access.askCode(token, '0803 111 0000');
    await repo(Partner).update(ngozi, { email: 'ngozi@example.com' });
    expect(out[0]).toMatchObject({ by: 'sms', to: '+2348031110000' });
    const wrong = out[0].code === '111111' ? '222222' : '111111';
    await Promise.all(Array.from({ length: 8 }, () => access.enter(token, wrong).catch(() => null)));
    await expect(access.enter(token, out[0].code)).rejects.toMatchObject(code('CODE_OVER'));
    for (let i = 0; i < 7; i++) { await db.query(`UPDATE client_links SET code_sent_at = now() - interval '2 minutes'`); await access.askCode(token, '0803 111 0000'); }
    expect(out).toHaveLength(5); // an hour
  });

  it('deliveries with the older name (SHP) and the new one (DEL) are in the same lists', async () => {
    const make = () => shipments.createDirect(user, { ...want(), branchId: IKEJA, customerId: ngozi, charge: 3000 });
    const a = await make(), b = await make();
    await repo(Shipment).update(a.id, { number: 'SHP-00018' });
    expect(b.number).toMatch(/^DEL-/);
    const p = await page(await tokenOf());
    expect(p.counts.all).toBe(2);
    expect(JSON.stringify(p)).toMatch(/SHP-00018/);
    expect(JSON.stringify(p)).toContain(b.number);
    // What the office sees and what a file is made from (exports.service.ts asks the same list).
    const list = async (q?: string) => (await shipments.list(T, { page: 1, limit: 20, q } as any)).data.map((s) => s.number).sort();
    expect(await list()).toEqual([b.number, 'SHP-00018'].sort());
    expect(await list('shp-00018')).toEqual(['SHP-00018']);
    expect(await list(b.number.toLowerCase())).toEqual([b.number]);
  });

  it("shows the day in numbers, with codes, steps and a page for the client's own customer", async () => {
    const token = await tokenOf(), session = await signIn(token);
    const make = async (receiverName: string, more: object) => { const s = await shipments.createDirect(user, { ...want({ receiverName }), branchId: IKEJA, customerId: ngozi, charge: 3000 }); await repo(Shipment).update(s.id, more); return s; };
    const out1 = await make('Kemi Ojo', { status: 'in_transit', dispatchedAt: new Date(Date.now() - 3600_000), truckDriver: 'Musa Bello', destinationAddress: { line1: '4 Admiralty Way', city: 'Lekki', latitude: 6.44, longitude: 3.45 } });
    const done = await make('Bisi Ola', { status: 'delivered', deliveredAt: new Date() }), before = await make('Tunde Ade', { status: 'delivered', deliveredAt: new Date(Date.now() - 3 * 86_400_000) });
    await make('Femi Alade', { status: 'delivery_failed' });
    await repo(VehiclePosition).save({ tenantId: T, shipmentId: out1.id, latitude: 6.5, longitude: 3.4, seenAt: new Date() });
    await db.query(`INSERT INTO cash_collections (tenant_id, shipment_id, branch_id, customer_partner_id, currency, expected, collected, method, fee_from, fee_kept, for_client, status) VALUES ($1, $2, $3, $4, 'NGN', 9000, 9000, 'cash', 'client', 0, 9000, 'driver')`, [T, done.id, IKEJA, ngozi]);
    // A rider from outside: on the map only once they say that this one is next.
    expect((await page(token)).deliveries.find((d: any) => d.receiver === 'Kemi Ojo').position).toBeNull();
    await repo(Shipment).update(out1.id, { goingThereAt: new Date() });
    const p = await page(token);
    expect(p.counts).toEqual({ all: 3, onTheWay: 1, delivered: 1, failed: 1, collected: 9000 });
    const kemi = p.deliveries.find((d: any) => d.receiver === 'Kemi Ojo');
    expect(kemi).toMatchObject({ rider: 'Musa', code: expect.stringMatching(/^\d{4}$/), position: { latitude: 6.5 }, destination: { latitude: 6.44 } });
    expect(kemi).not.toHaveProperty('charge'); // no prices before they sign in
    await db.query(`UPDATE organisation_settings SET settings = settings || $2::jsonb WHERE tenant_id = $1`, [T, { riderOnMap: false }]);
    expect((await page(token)).deliveries.find((d: any) => d.receiver === 'Kemi Ojo').position).toBeNull();
    await db.query(`UPDATE organisation_settings SET settings = settings || $2::jsonb WHERE tenant_id = $1`, [T, { riderOnMap: true }]);
    expect((await page(token, session)).deliveries[0]).toHaveProperty('charge', 3000);
    expect(p.deliveries.find((d: any) => d.receiver === 'Bisi Ola').code).toBeNull();
    // What happened: only the answered stop, in neutral words.
    const road = (kind: string, answer: string | null) => db.query(`INSERT INTO road_events (tenant_id, shipment_id, kind, answer, latitude, longitude, started_at, ended_at) VALUES ($1, $2, $3, $4, 6.5, 3.4, now(), now())`, [T, out1.id, kind, answer]);
    await road('stopped', 'traffic'); await road('stopped', 'rest'); await road('stopped', null); await road('sos', null);
    const one = await links.follow(token, out1.id);
    expect(one).toMatchObject({ receiver: 'Kemi Ojo', code: kemi.code });
    expect(one.steps.map((x) => x.text)).toEqual(expect.arrayContaining(['Order received', 'On the way with Musa', 'Held up by traffic near Ojota']));
    expect(one.steps).toHaveLength(3);
    const share = await links.share(token, out1.id);
    expect(share.words).toBe(`Hello Kemi, your order from Ngozi Shoes is with Horizon Dispatch. Follow it here: ${share.url} Your code is ${kemi.code}: say it to the rider only when you have your goods.`);
    // The days before are for who signed in.
    await expect(links.days(token)).rejects.toMatchObject(code('CLIENT_SIGN_IN'));
    const { data: days } = await links.days(token, session);
    expect(days).toMatchObject([{ all: 1, delivered: 1, failed: 0, collected: 0 }]);
    expect((await links.day(token, days[0].day, session)).data).toMatchObject([{ id: before.id, receiver: 'Tunde Ade' }]);
    expect(await links.follow(token, before.id, session)).toMatchObject({ status: 'delivered', code: null }); // older than the page of a receiver lasts
    expect((await links.file(token, {})).name).toBe(`deliveries-${today}.xlsx`);
    await expect(links.file(token, { from: days[0].day })).rejects.toMatchObject(code('CLIENT_SIGN_IN'));
    expect((await links.file(token, { from: days[0].day, to: today }, session)).buffer.length).toBeGreaterThan(1000);
    // "Did the rider come?" is asked of the client.
    await db.query(`INSERT INTO failed_visits (tenant_id, shipment_id, reason, at, by_rider) SELECT tenant_id, id, 'Nobody home', now(), true FROM shipments WHERE receiver_name = 'Femi Alade'`);
    const femi = p.deliveries.find((d: any) => d.receiver === 'Femi Alade').id;
    expect(await links.came(token, femi, false)).toMatchObject({ visit: { came: false } });
  });

  it('says nothing about codes when the business gives them to receivers itself', async () => {
    const token = await tokenOf(), s = await shipments.createDirect(user, { ...want(), branchId: IKEJA, customerId: ngozi });
    await repo(OrganisationSettings).update(T, { settings: { tellReceivers: true } as any });
    expect((await page(token)).deliveries[0].code).toBeNull();
    expect(await links.follow(token, s.id)).toMatchObject({ code: null, ready: null });
    expect((await links.share(token, s.id)).words).not.toMatch(/code/);
    await repo(OrganisationSettings).update(T, { settings: {} as any });
  });

  it('leaves out what the business has switched off', async () => {
    const set = (settings: object) => db.query(`UPDATE organisation_settings SET settings = $2 WHERE tenant_id = $1`, [T, settings]);
    const token = await tokenOf(), s = await shipments.createDirect(user, { ...want(), branchId: IKEJA, customerId: ngozi });
    const shared = (await links.share(token, s.id)).url.split('/').at(-1)!, updates = (links as any).updates;
    expect(await updates.page(shared)).toMatchObject({ status: 'draft' });
    const off = code('TURNED_OFF');
    try {
      await set({ clientRequests: false, customerLinks: false, cashAtDoor: false });
      expect(await page(token)).toMatchObject({ may: { send: false, share: false, cash: false } });
      await expect(links.ask(token, [want()] as any)).rejects.toMatchObject(off);
      await expect(links.share(token, s.id)).rejects.toMatchObject(off);
      await expect(updates.page(shared)).rejects.toBeDefined();
      await set({ cashAtDoor: false });
      await expect(links.ask(token, [want({ collectGoods: 500 })] as any)).rejects.toMatchObject(code('CASH_OFF'));
      await set({ clientPages: false });
      await expect(page(token)).rejects.toBeDefined();
      expect((await clientDay(db, 'https://atlas.example.com', T, ngozi)).url).toBeNull();
      await set({});
      await links.ask(token, [want({ collectGoods: 500 })] as any);
      expect(await cashStillOpen(db, T)).toEqual(['1 request of clients with money to collect']);
      expect(await stillOpen(db, T)).toContain('1 request of clients');
      expect(await stillOpen(db, '00000000-0000-4000-8000-000000000000')).toEqual([]);
    } finally { await set({}); }
  });

  it('closes with the client, and with the business', async () => {
    const token = await tokenOf();
    await repo(Partner).update(ngozi, { status: 'inactive' });
    await expect(page(token)).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
    await repo(Partner).update(ngozi, { status: 'active' });
    await repo(Tenant).update(T, { status: 'suspended' });
    await expect(links.ask(token, [want()])).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
    await expect(page("x' OR true --")).rejects.toMatchObject(code('CLIENT_PAGE_CLOSED'));
  });

  it('goes from what they typed to a delivery with a price', async () => {
    const token = await tokenOf();
    await links.ask(token, [want({ feeFrom: 'receiver', collectGoods: 20000, deliverOn: today }), want({ receiverName: 'Bisi Ola' })]);
    expect((await page(token)).requests).toHaveLength(2);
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
    const after = await page(token);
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
    expect((await page(token)).requests).toEqual(expect.arrayContaining([expect.objectContaining({ id: a.id, status: 'refused', reason: 'We do not go there' })]));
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
    expect((await page(mine)).deliveries).toEqual([]);
    expect(await links.follow(hers, d.id)).toMatchObject({ number: d.number });
    await expect(links.follow(mine, d.id)).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'));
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
    expect((await page(token, await signIn(token))).money).toMatchObject({ owes: { total: 7000, notBilled: { amount: 3000, count: 1 }, invoices: [{ number: 'INV-1', left: 4000, late: true }] }, collected: { ready: 20000, coming: 7000 } });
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
