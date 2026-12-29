/** Ask Atlas and the morning message against a real Postgres database (atlas_test_assistant), with an AI that answers what the test tells it to. */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Role } from '../access/entities/role.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { addDays, todayIn } from '../billing/days';
import { Branch } from '../branches/entities/branch.entity';
import { CASH_ENTITIES } from '../cash/cash.entity';
import { collectAtDoor } from '../cash/collect';
import { ClientLink, DeliveryRequest } from '../client-links/client-link.entity';
import { Consent, ConsentText } from '../consent/consent.entity';
import { MorningMessage } from '../day/day.entity';
import { MorningService } from '../day/morning.service';
import { CustomerMessage, TrackingLink } from '../delivery-updates/delivery-update.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { SalesInvoice, SalesInvoiceLine, SalesPayment } from '../invoices/invoice.entity';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { CustodyRecord } from '../pod/pod.entity';
import { earn } from '../rider-pay/earn';
import { RIDER_PAY_ENTITIES } from '../rider-pay/rider-pay.entity';
import { ROAD_ENTITIES } from '../road/road.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { FailedVisit, Shipment, ShipmentEvent, ShipmentLine } from '../shipments/shipment.entity';
import { MessageTemplate } from '../templates/template.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { AssistantService, READY } from './assistant.service';
import { AiGate } from './gate.service';
import { audioKind, ReadingService } from './reading.service';
import { LookupsService } from './lookups.service';
import { AssistantQuestion, AssistantUse } from './question.entity';

jest.setTimeout(60_000);
const OTHER = randomUUID(), today = todayIn('Africa/Lagos');
const ALL = ['shipments.view', 'partners.view', 'fleet.view', 'cash.view', 'cash.payout', 'invoices.view', 'private.prices', 'private.contacts'];
const code = (c: string) => ({ response: { code: c } });
const plain = (x: unknown) => JSON.stringify(x).replace(/\u00a0/g, ' ');

describe('Ask Atlas (real database)', () => {
  let db: DataSource, s: AssistantService, reading: ReadingService, lookups: LookupsService, morning: MorningService, T: string, IKEJA: string, LEKKI: string, musa: string, emeka: string, tolu: string, bisi: string, amaka: string, tunde: string, n = 0;
  let rights: Map<string, any>, live: any, ears: any, heard: any[] = [], spoken = '', most: number | null, replies: unknown[] = [], asked: { prompt: string; system: string }[] = [], told: any[] = [], emails: any[] = [];
  const repo = (e: any) => db.getRepository<any>(e);
  const user = (userId = amaka) => ({ userId, tenantId: T, email: 'a@b.ng' }) as any;
  const run = async (name: string, args: object = {}, branchId?: string) => lookups.run(await lookups.asker(user(), branchId), name, args as any);
  const make = async (more: any = {}, items = 'Bag of rice', quantityPlanned = 2) => {
    const d = await repo(Shipment).save({ tenantId: T, number: `SHP-${String(++n).padStart(5, '0')}`, branchId: IKEJA, customerPartnerId: tolu, driverId: musa, receiverName: 'Ada Obi', receiverPhone: '+2348031112222', destinationAddress: { line1: '4 Allen Avenue', city: 'Ikeja' }, status: 'dispatched', dispatchedAt: new Date(), charge: 3000, feeFrom: 'client', ...more });
    await repo(ShipmentLine).save({ tenantId: d.tenantId, shipmentId: d.id, lineNumber: 1, description: items, quantityPlanned });
    return d;
  };
  const bring = async (more: any = {}, paid?: any, ...items: [string?, number?]) => {
    const d = await make({ status: 'delivered', deliveredAt: new Date(), ...more }, ...items);
    await db.transaction(async (m) => { await collectAtDoor(m, d, paid, null); await earn(m, d); });
    return d;
  };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_assistant', [...RIDER_PAY_ENTITIES, ...CASH_ENTITIES, ...ROAD_ENTITIES, SalesInvoice, SalesInvoiceLine, SalesPayment, Shipment, ShipmentLine, ShipmentEvent, FailedVisit, CustodyRecord, TrackingLink, CustomerMessage, ClientLink, DeliveryRequest, Driver, Vehicle, Partner, Branch, OrganisationSettings, Tenant, User, Role, RoleAssignment, PlatformAdmin, Consent, ConsentText, MessageTemplate, MorningMessage, AssistantQuestion, AssistantUse]);
    T = (await repo(Tenant).save({ name: 'Horizon Dispatch', slug: 'horizon-dispatch', country: 'NG' })).id;
    for (const tenantId of [T, OTHER]) await repo(OrganisationSettings).save({ tenantId, tradingName: 'Horizon Dispatch', country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', settings: { riderPay: 'fixed', riderPayValue: 1000 } });
    [IKEJA, LEKKI] = (await repo(Branch).save([{ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active' }, { tenantId: T, code: 'LEK', name: 'Lekki', status: 'active' }])).map((b: any) => b.id);
    const rider = async (fullName: string, i: number) => (await repo(Driver).save({ tenantId: T, branchId: IKEJA, code: `D${i}`, fullName, phone: '+2348030000000', licenceNumber: `L${i}`, licenceExpiresAt: '2032-01-01', employmentType: 'employee' })).id;
    [musa, emeka] = [await rider('Musa Bello', 1), await rider('Emeka Obi', 2)];
    [tolu, bisi] = (await repo(Partner).save([{ tenantId: T, code: 'C1', name: 'Mama Tolu Cakes', status: 'active' }, { tenantId: T, code: 'C2', name: 'Bisi Fashion', status: 'active' }])).map((p: any) => p.id);
    await repo(Partner).save({ tenantId: OTHER, code: 'C1', name: 'Not Ours', status: 'active' });
    [amaka, tunde] = (await repo(User).save(['Amaka Eze', 'Tunde Alabi'].map((fullName, i) => ({ tenantId: T, fullName, email: `p${i}@example.com`, passwordHash: 'x', status: 'active' })))).map((u: any) => u.id);
    const role = await repo(Role).save({ tenantId: T, name: 'Owner', isSystem: true, permissions: [] });
    await repo(RoleAssignment).save({ tenantId: T, userId: amaka, roleId: role.id, scopeType: 'tenant', branchIds: [] });
    lookups = new LookupsService(db, { getAccess: async () => rights } as any);
    morning = new MorningService(db, { tell: async (_t: string, ids: string[], what: any) => void told.push({ ids, ...what }) } as any, { emailLater: async (...x: any[]) => void emails.push(x) } as any, { get: () => 'https://atlas.example' } as any);
    const ai = { ask: async (_t: string, prompt: string, o: any) => { asked.push({ prompt, system: o.system }); const r = replies.shift(); if (r instanceof Error) throw r; return { text: typeof r === 'string' ? r : JSON.stringify(r ?? {}) }; } };
    const gate = new AiGate(db, { resolve: async (_t: string, kind: string) => (kind === 'speech' ? ears : live) } as any, { getPlan: async () => ({ maxQuestions: most }) } as any);
    reading = new ReadingService(db, gate, ai as any, { words: async (_t: string, x: any) => { heard.push(x); return spoken; } } as any, { getAccess: async () => rights } as any);
    s = new AssistantService(repo(AssistantQuestion), lookups, ai as any, gate, morning, { record: jest.fn() } as any);
  });
  afterAll(() => db?.destroy());
  beforeEach(async () => {
    await db.query('TRUNCATE rider_rates, rider_earnings, rider_payments, cash_collections, cash_handovers, shipments, shipment_lines, failed_visits, road_events, sales_invoices, sales_payments, assistant_questions, assistant_use, consents, morning_messages, delivery_requests');
    await repo(Consent).save({ tenantId: T, kind: 'ai', version: 0, userId: amaka, name: 'Amaka Eze' });
    rights = new Map(ALL.map((k) => [k, 'all'])); live = { provider: 'gemini', settings: { model: 'm' } }; ears = null; heard = []; most = null; replies = []; asked = []; told = []; emails = [];
  });

  it('chooses, looks up and puts into words; the AI sees no figure before it chose', async () => {
    await bring({ dispatchedAt: new Date() }); await make({}, 'Bag of beans', 5); await make({ status: 'draft', driverId: null, dispatchedAt: null });
    replies = [{ look: [{ name: 'deliveries', which: 'sent', item: 'bags' }] }, { answer: '7 bags went out today, on 2 deliveries.' }];
    const r = await s.ask(user(), { question: 'How many bags have we sent out today?' });
    expect(r).toMatchObject({ answer: '7 bags went out today, on 2 deliveries.', note: null, provider: 'Google Gemini', found: [{ title: 'Deliveries sent out with "bags"', href: '/shipments' }] });
    expect(r.found[0].rows.slice(0, 2)).toEqual([['Deliveries', '2', '0'], ['Items with "bags"', '7', '0']]);
    expect(asked[0].system + asked[0].prompt).not.toMatch(/₦|SHP-/);
    expect(asked[1].prompt).toContain('"7"');
  });

  it('a figure that is in no record: one more try, then only the tables', async () => {
    await bring();
    replies = [{ look: [{ name: 'deliveries' }] }, { answer: 'You did 45 deliveries.' }, { answer: 'You did 1 delivery.' }];
    expect((await s.ask(user(), { question: 'Deliveries?' })).answer).toBe('You did 1 delivery.');
    expect(asked[2].prompt).toContain('45');
    replies = [{ look: [{ name: 'deliveries' }] }, { answer: 'You did 45.' }, { answer: 'You did 46.' }];
    expect(await s.ask(user(), { question: 'Deliveries?' })).toMatchObject({ answer: null, provider: null, note: expect.stringContaining('left out'), found: [{ name: 'deliveries' }] });
  });

  it('only what the asker may see, whatever the AI asks for', async () => {
    await bring({}, undefined); await bring({ branchId: LEKKI });
    rights = new Map<string, any>([['shipments.view', [LEKKI]]]);
    replies = [{ look: [{ name: 'riders' }, { name: 'constructor' }, { name: 'deliveries', branch: 'Ikeja' }, { name: 'deliveries', by: 'rider' }] }, { answer: 'I cannot see that.' }];
    const r = await s.ask(user(), { question: 'Who has cash?' });
    expect(asked[0].system).not.toMatch(/"riders"|"owed"|"money"|price of those/);
    expect(r.found.map((f) => f.note ?? f.rows[0][1])).toEqual([expect.stringContaining('may not see'), expect.stringContaining('may not see'), '0', expect.stringContaining('may not see')]);
    expect(plain(r.found)).not.toMatch(/₦|Musa|Tolu/);
    expect((await run('deliveries')).rows).toEqual([['Deliveries', '1', '0'], ['Items', '2', '0'], ['Of those, late', '0', '0']]);
    expect((await run('list', { find: 'Ada' })).headers).toEqual(['Delivery', 'Receiver', 'Town', 'Due', 'Where it stands']);
    rights.set('fleet.view', [IKEJA]).set('cash.view', 'all').set('private.prices', 'all');
    expect((await run('riders')).rows).toEqual([['Musa Bello', '₦0', '₦0', '1', '0', '0'].map((x) => expect.stringMatching(x.replace('₦', '₦\\s?')))]);
  });

  it('every lookup runs, and none holds a phone number, a street or another business', async () => {
    const first = await bring({ feeFrom: 'receiver', collectGoods: 20000 }, { amount: 23000, method: 'cash' }); await bring({ customerPartnerId: bisi, driverId: emeka }, undefined, 'Shoes', 3);
    const bad = await make({ status: 'delivery_failed' }); await make({ expectedDeliveryTo: addDays(today, -1) });
    await repo(FailedVisit).save({ tenantId: T, shipmentId: bad.id, driverId: musa, reason: 'Not at home', came: false });
    await repo(SalesInvoice).save({ tenantId: T, number: 'INV-1', branchId: IKEJA, customerPartnerId: bisi, currency: 'NGN', issuedOn: addDays(today, -20), dueOn: addDays(today, -5), billTo: {}, subtotal: 9000, tax: 0, total: 9000, paid: 2000, status: 'open', taxRate: 0, createdBy: amaka });
    const a = await lookups.asker(user()), all: any = {};
    for (const name of lookups.names(a)) all[name] = await lookups.run(a, name, name === 'who_has' ? { number: first.number } : {});
    for (const by of ['day', 'client', 'rider', 'town', 'item']) all[by] = await lookups.run(a, 'deliveries', { by });
    for (const by of ['rider', 'client']) all[`f_${by}`] = await lookups.run(a, 'failed_visits', { by });
    const text = plain(all);
    expect(text).not.toMatch(/\+234|Allen|Not Ours|example\.com/);
    expect(plain(all.riders.rows[0])).toBe('["Musa Bello","₦23,000","₦0","1","1","1","₦1,000","₦1,000"]');
    expect(plain(all.owed.rows)).toContain('["Bisi Fashion","₦7,000","₦7,000"');
    expect(plain(all.money.rows)).toContain('["Left after the pay of riders","₦4,000","₦0"]');
    expect(all.failed_visits.rows).toEqual([['Not at home', '1', '1', '0']]);
    expect(all.who_has.rows[0].slice(0, 2)).toEqual(['Goods', 'the receiver']);
    expect(plain(all.who_has.rows[1])).toContain('"the rider","Musa Bello"');
    expect(all.item.rows).toEqual([['bag of rice', '2', '1'], ['shoes', '3', '1']].sort((x, y) => Number(y[1]) - Number(x[1])));
    expect((await run('list', { group: 'late' })).rows).toHaveLength(1);
    expect((await run('to_clients')).note).toContain('Every client');
  });

  it('a name that could be two people is not guessed, and a date that makes no sense is today', async () => {
    await repo(Driver).save({ tenantId: T, branchId: IKEJA, code: 'D9', fullName: 'Musa Sani', phone: '1', licenceNumber: 'L9', licenceExpiresAt: '2032-01-01', employmentType: 'employee' });
    expect((await run('deliveries', { rider: 'Musa' })).note).toMatch(/Musa Bello, Musa Sani|Musa Sani, Musa Bello/);
    expect((await run('deliveries', { client: 'Not Ours' })).note).toContain('no client called that');
    expect((await run('deliveries', { client: 'mama tolu', from: '2026-02-31', to: 'x' })).period).toBe((await run('deliveries')).period);
    await db.query(`DELETE FROM drivers WHERE code = 'D9'`);
  });

  it('answers without any AI: none connected, not answering, or a sentence instead of an answer', async () => {
    await make({ status: 'draft', driverId: null });
    live = null;
    expect(await s.ask(user(), { question: 'which ones have no rider abeg' })).toMatchObject({ answer: null, note: expect.stringMatching(/No AI is connected.*Which deliveries have no rider/), found: [{ rows: [[expect.stringMatching(/^SHP-/), 'Mama Tolu Cakes', 'Ada Obi', 'Ikeja', 'none', '', 'waiting, no rider']] }] });
    expect(await s.ask(user(), { question: 'purple elephants' })).toMatchObject({ found: [], note: expect.stringContaining('ready questions') });
    expect((await s.ask(user(), { question: `where is SHP-${String(n).padStart(5, '0')}` })).found[0]).toMatchObject({ name: 'who_has' });
    live = { provider: 'groq' }; replies = [new Error('down')];
    expect(await s.ask(user(), { question: 'who owes me' })).toMatchObject({ note: expect.stringContaining('did not answer'), found: [{ name: 'owed' }] });
    replies = [new Error('down')];
    expect(await s.ask(user(), { ready: 'cash' })).toMatchObject({ answer: null, note: expect.stringContaining('did not answer'), found: [{ name: 'riders' }] });
    replies = [{ say: 'I only know about your deliveries.' }];
    expect(await s.ask(user(), { question: 'Tell me a joke' })).toMatchObject({ answer: 'I only know about your deliveries.', found: [] });
  });

  it("stops at the month's limit, also when two ask at once, and still answers the ready questions", async () => {
    most = 1; replies = [{ answer: 'Nothing is late.' }, { answer: 'Nothing is late.' }];
    const two = await Promise.all([s.ask(user(), { ready: 'late' }), s.ask(user(), { ready: 'late' })]);
    expect(two.map((x) => !!x.answer).sort()).toEqual([false, true]);
    expect(await s.ask(user(), { question: 'what is late' })).toMatchObject({ note: expect.stringContaining('used up'), found: [{ name: 'list' }, { name: 'road' }] });
    expect((await s.start(user())).left).toEqual({ of: 1, used: 1 });
    await s.forget(user());
    expect((await s.start(user())).left).toEqual({ of: 1, used: 1 });
  });

  it('in a shop that delivers its own goods there are no clients, only customers', async () => {
    await db.query(`UPDATE organisation_settings SET settings = settings || '{"delivers":"own"}' WHERE tenant_id = $1`, [T]);
    try {
      await make({ customerPartnerId: null });
      const a = await lookups.asker(user()), { ready } = await s.start(user());
      expect(lookups.names(a)).toEqual(expect.not.arrayContaining(['owed', 'to_clients']));
      expect(`${lookups.help(a)} ${JSON.stringify(ready)}`).not.toMatch(/client|receiver/i);
      expect((await run('list')).headers).toEqual(['Delivery', 'Customer', 'Town', 'Rider', 'Due', 'Where it stands']);
      expect((await run('owed')).title).toBe('Not available');
      expect((await run('deliveries', { by: 'client' })).rows).toEqual([]);
      replies = [{ look: [] }, { answer: 'Fine.' }];
      await s.ask(user(), { question: 'How are things?' } as any);
      expect(asked[0].system).toMatch(/there are no clients/);
      expect(asked[0].system).not.toMatch(/a client sends|software for a dispatch company/);
    } finally { await db.query(`UPDATE organisation_settings SET settings = settings - 'delivers' WHERE tenant_id = $1`, [T]); }
  });

  it('nothing goes to the AI before somebody agreed', async () => {
    await repo(Consent).createQueryBuilder().delete().execute();
    expect(await s.ask(user(), { ready: 'late' })).toMatchObject({ answer: null, found: [{ name: 'list' }, { name: 'road' }] });
    expect(asked).toEqual([]);
    const { consent } = await s.start(user());
    expect(consent).toMatchObject({ title: 'What goes to the AI service' });
    expect((await s.agree(user(), consent!.version)).consent).toBeNull();
    replies = [{ answer: 'Nothing is late.' }];
    expect((await s.ask(user(), { ready: 'late' })).answer).toBe('Nothing is late.');
  });

  it('keeps questions to whoever asked, remembers the last ones, and hides them when a right is gone', async () => {
    replies = [{ answer: 'All fine.' }, { say: 'Yes.' }];
    const one = await s.ask(user(), { ready: 'cash' });
    expect((await s.ask(user(), { question: 'Sure?', chatId: one.chatId })).chatId).toBe(one.chatId);
    expect(asked[1].prompt).toContain('Earlier answer: All fine.');
    expect(await s.mine(user(tunde))).toEqual([]);
    await expect(s.helpful(user(tunde), one.id, true)).rejects.toMatchObject(code('QUESTION_NOT_FOUND'));
    expect(await s.mine(user())).toHaveLength(2);
    rights.delete('cash.view');
    expect(await s.mine(user())).toEqual([]);
    await expect(s.ask(user(), { ready: 'cash' })).rejects.toMatchObject(code('QUESTION_NOT_FOUND'));
  });

  it('understands a ready question by its own words', () => { for (const r of READY) expect([r.key, READY.find((x) => x.hear.test(r.text))?.key]).toEqual([r.key, r.key]); });

  it('tells the owners in the morning, once, and only what there is', async () => {
    expect(await morning.lines(T)).toEqual([]);
    await make({ status: 'draft', driverId: null, expectedDeliveryTo: today }); await make({ expectedDeliveryTo: today }); await make({ expectedDeliveryTo: addDays(today, -2) }); await make({ status: 'delivery_failed' });
    await bring({ feeFrom: 'receiver' }, { amount: 3000, method: 'cash' });
    await repo(DeliveryRequest).save({ tenantId: T, partnerId: tolu, branchId: IKEJA, details: {}, status: 'waiting' }).catch(() => undefined);
    const lines = (await morning.lines(T)).map((l) => l.text.replace(/\u00a0/g, ' '));
    expect(lines).toEqual(expect.arrayContaining(['2 deliveries for today', '1 delivery has no rider yet', '1 delivery is late: past the promised time and not delivered', '1 failed delivery is still with a rider', '₦3,000 in cash is not in the office: Musa Bello ₦3,000']));
    expect((await s.start(user())).brief.length).toBe(lines.length);
    expect((await s.start(user(tunde))).brief).toEqual([]);
    // The hour it is now in Lagos may be any: ask for the message at an hour that fits, or see that nothing goes out.
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Africa/Lagos' }).format(new Date()));
    const sent = await Promise.all([morning.tellAll(), morning.tellAll()]);
    expect(sent[0] + sent[1]).toBe(hour >= 7 && hour <= 11 ? 1 : 0);
    told = []; emails = [];
    expect(await morning.tell(T)).toBe(true);
    expect(told).toMatchObject([{ ids: [amaka], title: 'Good morning. 2 deliveries for today', href: '/ask' }]);
    expect(emails).toHaveLength(1);
    expect(emails[0][3]).toContain('https://atlas.example/today');
    expect(await morning.tell(OTHER)).toBe(false);
  });

  describe('reading deliveries and listening', () => {
    const TEXT = 'Mama Tolu say make una carry 3 bags of rice go give Tunde Bello 0803 111-2222, opposite the yellow church Yaba. He go pay 20k. Tomorrow.';
    const agreed = (kind: string) => repo(Consent).save({ tenantId: T, kind, version: 0, userId: amaka, name: 'Amaka Eze' });
    const row = { name: 'Tunde Bello', phone: '08031112222', address: 'opposite the yellow church Yaba', item: 'bags of rice', quantity: 3, collect: '20000', note: '' };

    it('reads a message into rows, finds the client on our side, and saves nothing', async () => {
      rights.set('shipments.manage', 'all');
      expect(await reading.read(user(), TEXT)).toMatchObject({ deliveries: [], why: 'Nobody has agreed yet to what goes to the AI.' });
      expect(asked).toHaveLength(0);
      await agreed('orders');
      replies = [{ client: 'Mama Tolu', pickup: '', day: addDays(today, 1), deliveries: [row] }];
      expect(await reading.read(user(), TEXT)).toMatchObject({
        why: null, client: { id: tolu, label: 'Mama Tolu Cakes' }, deliverOn: addDays(today, 1), pickup: null,
        deliveries: [{ name: 'Tunde Bello', phone: '08031112222', address: 'opposite the yellow church Yaba', item: 'bags of rice', quantity: '3', collect: '20000', check: {} }],
      });
      expect(asked[0].prompt).toBe(`Text:\n${TEXT}`); // the text, and no list of clients
      expect(await repo(Shipment).count()).toBe(0);
      expect((await repo(AssistantUse).find())[0]).toMatchObject({ used: 1, spoken: 0 });
    });

    it('leaves out a phone and an amount that are not in the text, and says which words are strange', async () => {
      await agreed('orders');
      replies = [{ client: 'Nobody Known', day: '2020-01-01', deliveries: [{ ...row, phone: '08039998888', collect: '25000', address: '12 Herbert Macaulay Way Yaba', quantity: 7 }, 'nonsense', {}] }];
      const r = await reading.read(user(), TEXT);
      expect(r).toMatchObject({ client: null, clientSaid: 'Nobody Known', deliverOn: null });
      expect(r.deliveries).toHaveLength(1);
      expect(r.deliveries[0]).toMatchObject({ phone: '', collect: '', quantity: '1', check: { phone: expect.stringContaining('not in the text'), collect: expect.stringContaining('25,000'), address: 'Not in the text: 12 Herbert Macaulay Way. Check it.', quantity: expect.any(String) } });
    });

    it('says so when the AI is silent, or the month is used up', async () => {
      await agreed('orders');
      replies = [new Error('down')];
      expect(await reading.read(user(), TEXT)).toMatchObject({ deliveries: [], why: 'The AI did not answer just now.' });
      most = 1;
      expect((await reading.read(user(), TEXT)).why).toContain('used up');
    });

    it('turns a recording into words, only a real one, after the yes, within the month', async () => {
      rights.set('ai.ask', 'all');
      const file = (head: string) => ({ buffer: Buffer.from(head, 'latin1'), originalname: 'x', mimetype: 'text/plain', size: 20 });
      await expect(reading.listen(user(), file('OggS0000'))).rejects.toMatchObject(code('PERMISSION_DENIED')); // it is for deliveries, not for questions
      rights.set('shipments.manage', 'all');
      ears = { provider: 'spitch', settings: {} }; spoken = 'Who still has my cash?';
      await expect(reading.listen(user(), file('OggS0000'))).rejects.toMatchObject(code('CANNOT_LISTEN'));
      const { voice } = await reading.tools(user());
      expect(voice).toMatchObject({ by: 'Spitch', consent: { kind: 'voice' } });
      expect((await reading.agree(user(), 'voice', voice.consent!.version)).voice.consent).toBeNull();
      await expect(reading.listen(user(), file('<html>'))).rejects.toMatchObject(code('NOT_AUDIO'));
      expect(await reading.listen(user(), file('OggS0000'))).toEqual({ text: 'Who still has my cash?' });
      expect(heard[0]).toMatchObject({ type: 'audio/ogg', name: 'voice.ogg' });
      spoken = ' ... ';
      await expect(reading.listen(user(), file('OggS0000'))).rejects.toMatchObject(code('HEARD_NOTHING'));
      most = 2;
      await expect(reading.listen(user(), file('OggS0000'))).rejects.toMatchObject(code('CANNOT_LISTEN'));
      rights = new Map();
      await expect(reading.listen(user(), file('OggS0000'))).rejects.toMatchObject(code('PERMISSION_DENIED'));
      expect(['\x1a\x45\xdf\xa3', '0000ftypM4A ', 'RIFF0000WAVE', 'ID3', '\xff\xfb'].map((h) => audioKind(Buffer.from(h, 'latin1'))?.ending)).toEqual(['webm', 'm4a', 'wav', 'mp3', 'mp3']);
    });
  });
});
