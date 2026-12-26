/** Writing to customers and colleagues, against a real Postgres database (atlas_test_messages, emptied on every run). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { ATLAS } from '../notices/notice.entity';
import { Shipment, ShipmentLine } from '../shipments/shipment.entity';
import { MessageTemplate } from '../templates/template.entity';
import { ShipmentArrival, VehiclePosition } from '../tracking/position.entity';
import { MESSAGE_ENTITIES, SentMessage } from './message.entity';
import { MessagesService } from './messages.service';

jest.setTimeout(60_000);
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab), LAG = id(0xb1), ABJ = id(0xb2);
const ada: any = { userId: id(0xa1), tenantId: T }, musa: any = { userId: id(0xa2), tenantId: T }, ngozi: any = { userId: id(0xa3), tenantId: T };
const KEMI = id(0xc1), BOLA = id(0xc2), QUIET = id(0xc3), THEIRS = id(0xc4);
const refused = async (p: Promise<unknown>, code: string) => expect(await p.then(() => null, (e) => e.getResponse())).toMatchObject({ code });

describe('Messages (real database)', () => {
  let db: DataSource, messages: MessagesService, n = 0, fails = false;
  const out: { by: string; to: string; what: any }[] = [];
  const told: any[] = [];
  const say = (by: string) => async (_: string, to: string, a: any, b?: any) => { if (fails) return { sent: false, error: 'It is down.' }; out.push({ by, to, what: b ?? a }); return { sent: true }; };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_messages', [...MESSAGE_ENTITIES, MessageTemplate, Shipment, ShipmentLine, ShipmentArrival, VehiclePosition]);
    await db.query(`DROP TABLE IF EXISTS users, platform_admins, organisation_settings, partners, orders, vehicles, drivers, locations, products CASCADE`);
    await db.query(`CREATE TABLE users (id uuid, tenant_id uuid, full_name text, status text)`);
    await db.query(`CREATE TABLE platform_admins (id uuid, full_name text)`);
    await db.query(`CREATE TABLE organisation_settings (tenant_id uuid, trading_name text, contact_phone text, contact_email text, logo_url text, brand_color text, timezone text, settings jsonb)`);
    await db.query(`CREATE TABLE partners (id uuid, tenant_id uuid, name text, phone text, email text, updates_by text, branch_id uuid, is_customer boolean, status text)`);
    await db.query(`CREATE TABLE orders (id uuid, tenant_id uuid, customer_partner_id uuid)`);
    await db.query(`CREATE TABLE vehicles (id uuid, tenant_id uuid, registration_number text)`);
    await db.query(`CREATE TABLE drivers (id uuid, tenant_id uuid, full_name text)`);
    await db.query(`CREATE TABLE locations (id uuid, tenant_id uuid, name text)`);
    await db.query(`CREATE TABLE products (id uuid, tenant_id uuid, name text)`);
    await db.query(`INSERT INTO users VALUES ($1,$4,'Ada Eze','active'), ($2,$4,'Musa Sani','active'), ($3,$4,'Ngozi Obi','inactive')`, [ada.userId, musa.userId, ngozi.userId, T]);
    await db.query(`INSERT INTO organisation_settings VALUES ($1,'Chi Foods','+2348010000000',NULL,NULL,NULL,'Africa/Lagos')`, [T]);
    await db.query(`INSERT INTO partners VALUES ($1,$5,'Kemi Stores','+2348030000001','kemi@example.com',NULL,NULL,true,'active'), ($2,$5,'Bola Mart','+2348030000002',NULL,'sms',$7,true,'active'), ($3,$5,'Quiet Shop','+2348030000003',NULL,'none',NULL,true,'active'), ($4,$6,'Not ours','+2348030000004',NULL,NULL,NULL,true,'active')`, [KEMI, BOLA, QUIET, THEIRS, T, OTHER, ABJ]);
    messages = new MessagesService(db, { email: say('email'), sms: say('sms'), whatsapp: say('whatsapp') } as any, { resolve: async (_: string, k: string) => (k === 'sms' ? null : {}) } as any,
      { tell: async (_: string, to: string[], w: any) => void told.push({ to, ...w }) } as any, { address: async () => 'https://atlas.example.com/t/abc' } as any, { record: async () => undefined } as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => { out.length = told.length = 0; fails = false; await db.query('TRUNCATE sent_messages, ready_messages, shipments, shipment_lines, shipment_arrivals'); });

  const load = async (customerPartnerId: string | null = KEMI, extra: object = {}) => {
    const s: any = await db.getRepository(Shipment).save({ tenantId: T, number: `SHP-${++n}`, branchId: LAG, sourceType: 'direct', status: 'in_transit', dispatchedAt: new Date(), customerPartnerId, truckPlate: 'KJA-1', truckDriver: 'Sani Umar', receiverName: 'Kemi', ...extra } as any);
    await db.getRepository(ShipmentLine).save({ tenantId: T, shipmentId: s.id, lineNumber: 1, description: 'Rice', quantityPlanned: 7777 } as any);
    return s as Shipment;
  };

  it('fills in the ready messages, and leaves out what is not known', async () => {
    const s = await load();
    const first = await messages.compose(ada, 'customer', 'all', s.id);
    expect(first).toMatchObject({ customer: { id: KEMI, refused: false }, deliveries: [{ id: s.id }], ways: [{ channel: 'whatsapp', why: null }, { channel: 'email', sentTo: 'kemi@example.com', why: null }, { channel: 'sms', why: 'Not connected yet' }] });
    expect(first.ready.find((r) => r.id === 'late')!.text).toBe('Your delivery is running late. Sorry about that.');
    await db.getRepository(ShipmentArrival).save({ shipmentId: s.id, tenantId: T, arrivesAt: new Date('2030-01-01T13:30:00Z'), kmLeft: 3, source: 'traffic', checkedAt: new Date() } as any);
    const then = await messages.compose(ada, 'customer', 'all', s.id);
    expect(then.ready.find((r) => r.id === 'late')!.text).toMatch(/^Your delivery is running late. Sorry about that. We now expect it about 2:30\spm.$/);
    expect((await messages.compose(ada, 'team', 'all', s.id)).ready.find((r) => r.id === 'check')!.text).toBe('Please check on KJA-1. Call the rider, Sani, and tell me what you find.');
  });

  it('writes to the customer with the link to follow it, by the way that was chosen', async () => {
    const s = await load();
    await messages.send(ada, { to: 'customer', shipmentId: s.id, channel: 'whatsapp', text: 'It is late.\nSorry.' }, 'all');
    await messages.send(ada, { to: 'customer', shipmentId: s.id, channel: 'email', text: 'It is <b>late</b>.' }, 'all');
    expect(out[0]).toMatchObject({ by: 'whatsapp', to: '+2348030000001' });
    expect(out[0].what).toEqual(['Kemi Stores', s.number, 'Chi Foods', 'It is late. Sorry.', 'https://atlas.example.com/t/abc']);
    expect(out[1].what).toContain('https://atlas.example.com/t/abc');
    expect(out[1].what).not.toContain('<b>late</b>');
    expect(await db.getRepository(SentMessage).findBy({ status: 'sent' })).toHaveLength(2);
  });

  it("writes to the client's own number, and to a receiver only when the business tells receivers", async () => {
    const s = await load(KEMI, { receiverPhone: '+2348039990000' }), alone = await load(null, { receiverPhone: '+2348039990000' });
    await messages.send(ada, { to: 'customer', shipmentId: s.id, channel: 'whatsapp', text: 'It is late' }, 'all');
    expect(out[0].to).toBe('+2348030000001');
    const write = () => messages.send(ada, { to: 'customer', shipmentId: alone.id, channel: 'whatsapp', text: 'It is late' }, 'all');
    await refused(write(), 'NO_CLIENT');
    expect((await messages.compose(ada, 'customer', 'all', alone.id)).ways![0].why).toBe('No client on this delivery');
    await db.query(`UPDATE organisation_settings SET settings = '{"tellReceivers": true}'`);
    await write();
    expect(out[1].to).toBe('+2348039990000');
    await db.query(`UPDATE organisation_settings SET settings = NULL`);
  });

  it('writes to a customer without a delivery: no empty button, and not by WhatsApp', async () => {
    await messages.send(ada, { to: 'customer', customerId: KEMI, channel: 'email', text: 'Please call us.' }, 'all');
    expect(out[0].what).not.toContain('Follow your delivery');
    await refused(messages.send(ada, { to: 'customer', customerId: KEMI, channel: 'whatsapp', text: 'Please call us.' }, 'all'), 'WHATSAPP_NEEDS_DELIVERY');
  });

  it('respects who asked for no messages, whose delivery it is, and the branches of whoever writes', async () => {
    const s = await load();
    const to = (x: object, scope: any = 'all') => messages.send(ada, { to: 'customer', channel: 'email', text: 'Hello there', ...x } as any, scope);
    await refused(to({ customerId: QUIET }), 'CUSTOMER_REFUSED');
    await refused(to({ shipmentId: s.id, customerId: BOLA }), 'NOT_THEIR_DELIVERY');
    await refused(to({ customerId: THEIRS }), 'CUSTOMER_NOT_FOUND');
    await refused(to({ customerId: BOLA }, [LAG]), 'CUSTOMER_NOT_FOUND');
    await refused(to({ shipmentId: s.id }, [ABJ]), 'SHIPMENT_NOT_FOUND');
    await refused(to({}), 'NOBODY_CHOSEN');
    expect((await messages.customers(T, [LAG])).map((c: any) => c.name)).toEqual(['Kemi Stores', 'Quiet Shop']);
    expect(out).toEqual([]);
  });

  it('says when it did not go, keeps why, and lets it be sent again; but not the same thing twice', async () => {
    const s = await load();
    const send = () => messages.send(ada, { to: 'customer', shipmentId: s.id, channel: 'email', text: 'It is late' }, 'all');
    fails = true;
    await refused(send(), 'MESSAGE_NOT_SENT');
    expect(await db.getRepository(SentMessage).find()).toMatchObject([{ status: 'failed', problem: 'It is down.' }]);
    fails = false;
    await send();
    await refused(send(), 'JUST_SENT');
  });

  it('puts a message behind the bell of colleagues, with the trip but no amounts, for their eyes only', async () => {
    const s = await load();
    await refused(messages.send(ada, { to: 'team', shipmentId: s.id, userIds: [ngozi.userId], text: 'Please check' }, 'all'), 'COLLEAGUE_NOT_FOUND');
    await messages.send(ada, { to: 'team', shipmentId: s.id, userIds: [musa.userId], text: 'Please check', email: true }, 'all');
    expect(told).toMatchObject([{ to: [musa.userId], title: 'Ada Eze wrote to you about KJA-1', detail: 'Please check', email: true }]);
    const at = told[0].href.split('/').pop();
    expect((await messages.open(ada, at)).seenAt).toBeNull();
    const seen = await messages.open(musa, at);
    expect(seen).toMatchObject({ mine: true, sentBy: 'Ada Eze', trip: { vehicle: 'KJA-1', goods: ['Rice'] } });
    expect(JSON.stringify(seen)).not.toContain('7777');
    expect((await messages.open(ada, at)).seenAt).not.toBeNull();
    await messages.reply(musa, at, 'On my way');
    expect(told[1]).toMatchObject({ to: [ada.userId], title: 'Musa Sani wrote to you about KJA-1', detail: 'On my way' });
    await refused(messages.reply(ada, at, 'Not mine to answer'), 'MESSAGE_NOT_FOUND');
    await refused(messages.open(ngozi, at), 'MESSAGE_NOT_FOUND');
    await refused(messages.open({ ...musa, tenantId: OTHER }, at), 'MESSAGE_NOT_FOUND');
  });

  it("uses the business's words over the team's over Atlas's, and gives them back", async () => {
    const late = async (t = T) => (await messages.ready(t)).find((r) => r.key === 'late')!;
    await messages.saveReady(ada, ATLAS, 'late', { audience: 'customer', name: 'Running late', text: 'From the team' });
    expect(await late()).toMatchObject({ text: 'From the team', own: false });
    const { id: mine } = await messages.saveReady(ada, T, 'late', { audience: 'customer', name: 'Sorry', text: 'Ours, {{customer}}' });
    await messages.saveReady(ada, T, 'late', { audience: 'customer', name: 'Sorry', text: 'Ours again' });
    expect(await late()).toMatchObject({ text: 'Ours again', own: true, standard: { text: 'From the team' } });
    expect((await late(OTHER)).text).toBe('From the team');
    await messages.removeReady(ada, T, mine);
    expect((await late()).text).toBe('From the team');
    await refused(messages.saveReady(ada, T, null, { audience: 'team', name: 'New', text: 'Hi {{secret}}' }), 'UNKNOWN_FIELD');
    await messages.saveReady(ada, T, null, { audience: 'team', name: 'Buy diesel', text: 'Please buy diesel', hidden: true });
    expect((await messages.compose(ada, 'team', 'all')).ready.map((r) => r.name)).not.toContain('Buy diesel');
  });
});
