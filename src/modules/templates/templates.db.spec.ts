/** Message templates against a real Postgres database (atlas_test_templates). */
import { KINDS } from './kinds';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Role } from '../access/entities/role.entity';
import { RoleAssignment } from '../access/entities/role-assignment.entity';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { BillingSettings } from '../billing/billing.entity';
import { ATLAS, Notice } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';
import { Partner } from '../partners/entities/partner.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { OrganisationSettings } from '../settings/entities/organisation-settings.entity';
import { mail } from './mail';
import { MAIL_JOB, SEND_JOB, SendsService } from './sends.service';
import { MessageSend, TEMPLATE_ENTITIES } from './template.entity';
import { shopWords, TemplatesService, Whose } from './templates.service';
import { DEFAULT_OPERATIONAL_SETTINGS } from '../settings/entities/organisation-settings.entity';

describe('Message templates', () => {
  let db: DataSource, templates: TemplatesService, sends: SendsService;
  let amaka: Whose, bisi: Whose, ada: Whose, efe: Whose;
  let mails: { from: string; to: string; subject: string; html: string }[] = [];
  let jobs: { kind: string; payload: any; o: any }[] = [];
  let answer: object = { sent: true };
  const recorded: string[] = [];
  const invoice = { customer: 'Kemi Stores', number: 'INV-1', left: '₦5', bank: 'Bank: Lagos<br>Reference: INV-1', due: 'Monday' };
  const body = '<p>Dear {{customer}}, pay {{left}} for {{number}}</p>{{bank}}';

  beforeAll(async () => {
    db = await openTestDb('atlas_test_templates', [...TEMPLATE_ENTITIES, Tenant, User, Role, RoleAssignment, Notice, Partner, PlatformAdmin, PlatformRole, OrganisationSettings, BillingSettings]);
    const person = async (tenantId: string, fullName: string, isOwner: boolean): Promise<AuthUser> => {
      const u = await db.getRepository(User).save({ tenantId, fullName, email: `${fullName.split(' ')[0].toLowerCase()}@${tenantId.slice(0, 4)}.example.com`, passwordHash: 'x', isOwner });
      const role = await db.getRepository(Role).save({ tenantId, name: fullName, isSystem: isOwner, permissions: ['settings.manage'] });
      await db.getRepository(RoleAssignment).save({ tenantId, userId: u.id, roleId: role.id, scopeType: 'tenant' as never, assignedBy: u.id });
      return { userId: u.id, tenantId, email: u.email };
    };
    const business = async (name: string, color: string) => {
      const t = await db.getRepository(Tenant).save({ name, slug: randomUUID(), country: 'NG' });
      await db.getRepository(OrganisationSettings).save({ tenantId: t.id, tradingName: name, country: 'NG', currency: 'NGN', timezone: 'Africa/Lagos', dateFormat: 'DD/MM/YYYY', brandColor: color });
      return t.id;
    };
    const [eze, chi] = [await business('Eze Foods', '#aa0000'), await business('Chi Foods', '#00aa00')];
    const own = (user: AuthUser): Whose => ({ user, ws: user.tenantId, atlas: false });
    amaka = own(await person(eze, 'Amaka Eze', true));
    bisi = own(await person(eze, 'Bisi Adeyemi', false));
    ada = own(await person(chi, 'Ada Obi', true));
    const admin = await db.getRepository(PlatformAdmin).save({ email: 'efe@atlas.example.com', fullName: 'Efe Okoro', passwordHash: 'x' });
    efe = { user: { userId: admin.id, tenantId: '', email: admin.email, platform: true }, ws: ATLAS, atlas: true };
    await db.getRepository(BillingSettings).save({ id: 1, name: 'Atlas' });

    const send = async (from: string, to: string, subject: string, html: string) => { mails.push({ from, to, subject, html }); return answer; };
    const messaging = { email: send, emailLater: send } as any;
    const audit = { record: async (e: any) => void recorded.push(e.action) } as any;
    const queue = { add: async (kind: string, payload: any, o: any = {}) => jobs.push({ kind, payload, o }) } as any;
    const settings = { isModuleEnabled: async (_: string, m: string) => m !== 'staff', getOperational: async () => ({ ...DEFAULT_OPERATIONAL_SETTINGS }) } as any;
    const integrations = { resolve: async (_: string, kind: string) => (kind === 'email' ? { provider: 'zeptomail' } : null) } as any;
    templates = new TemplatesService(db, settings, messaging, new NoticesService(db, messaging, { get: () => 'http://web' } as any), audit, integrations);
    sends = new SendsService(db, templates, { requireScope: async () => 'all' } as any, messaging, queue, audit);
  });
  afterAll(async () => db?.destroy());
  beforeEach(() => { mails = []; jobs = []; answer = { sent: true }; });

  it('starts with the words Atlas came with, in the look of the business', async () => {
    const m = await mail(db, amaka.ws, 'invoice', invoice);
    expect(m.subject).toBe('Invoice INV-1 from Eze Foods: ₦5');
    expect(m.html).toContain('#aa0000');
    expect(m.html).toContain('Bank: Lagos<br>Reference: INV-1');
    const { kinds } = await templates.list(amaka);
    expect(kinds).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'invoice', inUse: null, templates: 0 })]));
    expect(kinds.some((k: any) => k.key === 'notice.leave' || k.key.startsWith('atlas.'))).toBe(false); // staff is off; Atlas's own aren't theirs
  });

  it("a business's own words go out for that business only, and the owners hear about it", async () => {
    const a = await templates.save(bisi, null, { kind: 'invoice', name: 'Plain', subject: 'Pay {{number}}', body });
    const b = await templates.save(bisi, null, { kind: 'invoice', name: 'Christmas', subject: 'Merry Christmas: {{number}}', body });
    expect((await mail(db, amaka.ws, 'invoice', invoice)).subject).toContain('from Eze Foods'); // saved isn't in use
    await templates.use(bisi, a.id);
    await templates.use(bisi, b.id);
    expect(await mail(db, amaka.ws, 'invoice', invoice)).toEqual({ subject: 'Merry Christmas: INV-1', html: '<p>Dear Kemi Stores, pay ₦5 for INV-1</p>Bank: Lagos<br>Reference: INV-1' });
    expect((await mail(db, ada.ws, 'invoice', invoice)).subject).toContain('from Chi Foods');
    const told = await db.getRepository(Notice).findBy({ userId: amaka.user.userId });
    expect(told.map((n) => n.detail)).toEqual(expect.arrayContaining(['Template: Christmas. By Bisi Adeyemi.']));

    await expect(templates.remove(bisi, b.id)).rejects.toMatchObject({ response: { code: 'TEMPLATE_IN_USE' } });
    await expect(templates.get(ada, b.id)).rejects.toMatchObject({ response: { code: 'TEMPLATE_NOT_FOUND' } });
    await expect(templates.use(ada, b.id)).rejects.toMatchObject({ response: { code: 'TEMPLATE_NOT_FOUND' } });
    await templates.standard(bisi, 'invoice');
    expect((await mail(db, amaka.ws, 'invoice', invoice)).subject).toContain('from Eze Foods');
    await templates.remove(bisi, b.id);
  });

  it('a shop sees only the messages it sends, about its customers', () => {
    const left = KINDS.filter((k) => k.by === 'business' && k.area !== 'Clients').flatMap((k) => [k.area, k.name, k.when, k.to, ...k.fields.map((f) => f.label)].map(shopWords));
    expect(left.length).toBeGreaterThan(20);
    expect(left.filter((t) => /client|receiver/i.test(t))).toEqual([]);
  });

  it('two people choosing at once leave one in use', async () => {
    const all = await Promise.all([1, 2, 3, 4].map((n) => templates.save(amaka, null, { kind: 'password', name: `Try ${n}`, subject: 'New password', body: '<a href="{{link}}">Go</a>' })));
    await Promise.all(all.map((t) => templates.use(amaka, t.id)));
    expect((await templates.kind(amaka, 'password')).templates.filter((t) => t.inUse)).toHaveLength(1);
    await templates.standard(amaka, 'password');
  });

  it('refuses what would not work, and says why', async () => {
    const wrong = async (dto: any) => (await templates.preview(amaka, dto)).problems.join(' ');
    expect(await wrong({ kind: 'password', subject: 'Hi', body: 'No link' })).toContain('{{link}}');
    expect(await wrong({ kind: 'invoice', subject: '{{number}}', body: 'Pay {{left}} to account 999' })).toContain('{{bank}}');
    expect(await wrong({ kind: 'invoice', subject: '', body })).toContain('subject');
    expect(await wrong({ kind: 'invoice', subject: 'x', body: `${body}{{nonsense}}` })).toContain('{{nonsense}}');
    await expect(templates.save(amaka, null, { kind: 'password', name: 'Bad', subject: 'Hi', body: 'No link' })).rejects.toMatchObject({ response: { code: 'TEMPLATE_NOT_READY' } });
    expect(await wrong({ kind: 'free', subject: 'x', design: (await templates.kind(amaka, 'free')).start.design })).toContain('Write the message');
    await expect(templates.kind(amaka, 'atlas.invoice')).rejects.toMatchObject({ response: { code: 'MESSAGE_KIND_NOT_FOUND' } });
    const t = await templates.save(amaka, null, { kind: 'invoice', name: 'Clean', subject: '{{number}}', body: `${body}<script>x</script>` });
    expect(t.body).not.toContain('script');
  });

  it("the Atlas team's version is the standard until a business has its own; a general one covers the others", async () => {
    const link = '<a href="{{link}}">Open</a>';
    const standard = await templates.save(efe, null, { kind: 'notice', name: 'House style', subject: 'Atlas: {{title}}', body: link });
    await templates.use(efe, standard.id);
    const send = (kind: string) => mail(db, amaka.ws, kind, { title: 'Late', link: 'http://web/x' }).then((m) => m.subject);
    expect(await send('notice.shipments')).toBe('Atlas: Late');
    expect((await templates.kind(amaka, 'notice.shipments')).start.subject).toBe('Atlas: {{title}}');
    const general = await templates.save(amaka, null, { kind: 'notice', name: 'Ours', subject: 'Eze: {{title}}', body: link });
    await templates.use(amaka, general.id);
    expect(await send('notice.shipments')).toBe('Eze: Late');
    const own = await templates.save(amaka, null, { kind: 'notice.shipments', name: 'Road', subject: 'On the road: {{title}}', body: link });
    await templates.use(amaka, own.id);
    expect([await send('notice.shipments'), await send('notice.messages')]).toEqual(['On the road: Late', 'Eze: Late']);
    // Atlas's own mail never takes a business's words.
    expect((await mail(db, amaka.ws, 'atlas.support', { number: 'SUP-1', reply: 'x', link: 'y' })).subject).toBe('SUP-1: Atlas replied');
  });

  it('a trial goes only to whoever asks', async () => {
    await templates.test(bisi, { kind: 'invoice', subject: 'Try {{number}}', body });
    expect(mails).toEqual([expect.objectContaining({ to: bisi.user.email, subject: '[Test] Try INV-00012' })]);
  });

  it('own messages: to chosen customers, once each, leaving out who refused and who never agreed', async () => {
    const add = (name: string, more: object = {}) => db.getRepository(Partner).save({ tenantId: amaka.ws, code: name, name, isCustomer: true, newsAgreedAt: new Date(), email: `${name.toLowerCase()}@shop.example.com`, ...more });
    const [kemi, tunde] = [await add('Kemi'), await add('Tunde')];
    await add('Halima', { updatesBy: 'none' });
    await add('Musa', { email: null });
    await add('Bola', { newsAgreedAt: null });
    await db.getRepository(Partner).save({ tenantId: ada.ws, code: 'Other', name: 'Other', isCustomer: true, email: 'other@shop.example.com' });
    const t = await templates.save(amaka, null, { kind: 'free', name: 'New prices', subject: 'Hello {{name}}', body: '<p>{{name}}, from {{business}}</p>' });
    expect(await sends.audience(amaka, { audience: 'customers', limit: 30 })).toMatchObject({ total: 2 });
    expect(await sends.audience(amaka, { audience: 'customers', q: 'kem', limit: 30 })).toMatchObject({ total: 1, data: [{ name: 'Kemi' }] });
    await expect(sends.audience(amaka, { audience: 'businesses', limit: 30 })).rejects.toBeTruthy();
    await expect(sends.send(amaka, t.id, { audience: 'customers', ids: [randomUUID()] })).rejects.toMatchObject({ response: { code: 'NOBODY_TO_SEND_TO' } });

    const s = await sends.send(amaka, t.id, { audience: 'customers' });
    expect(jobs).toEqual([expect.objectContaining({ kind: SEND_JOB, payload: { id: s.id } })]);
    await templates.save(amaka, t.id, { kind: 'free', name: 'New prices', subject: 'Changed later', body: 'x' });
    await sends.start({ id: s.id });
    await sends.start({ id: s.id }); // a job can run twice
    const each = jobs.filter((j) => j.kind === MAIL_JOB);
    expect(each).toHaveLength(2);
    await sends.one(each[0].payload);
    await sends.one(each[0].payload);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toMatch(/^Hello (Kemi|Tunde)$/);
    answer = { sent: false, provider: 'brevo', error: 'busy', again: true };
    await expect(sends.one(each[1].payload)).rejects.toThrow('busy');
    await sends.failed(each[1].payload, 'busy');
    expect(await sends.get(amaka, s.id)).toMatchObject({ status: 'done', total: 2, sent: 1, failed: 1 });
    await expect(sends.get(ada, s.id)).rejects.toMatchObject({ response: { code: 'SEND_NOT_FOUND' } });
    expect([kemi.id, tunde.id]).toHaveLength(2);
  });

  it('on a chosen day, unless it is called off', async () => {
    const t = await templates.save(amaka, null, { kind: 'free', name: 'Holiday', subject: 'We are closed', body: '<p>Bye</p>' });
    await expect(sends.send(amaka, t.id, { audience: 'people', at: '2020-01-01T00:00:00Z' })).rejects.toMatchObject({ response: { code: 'BAD_DAY' } });
    const s = await sends.send(amaka, t.id, { audience: 'people', at: new Date(Date.now() + 86_400_000).toISOString() });
    expect(jobs[0].o.inSeconds).toBeGreaterThan(86_000);
    await expect(templates.remove(amaka, t.id)).rejects.toMatchObject({ response: { code: 'TEMPLATE_WAITING' } });
    await expect(sends.cancel(ada, s.id)).rejects.toBeTruthy();
    expect(await sends.cancel(amaka, s.id)).toMatchObject({ status: 'cancelled' });
    await sends.start({ id: s.id });
    expect(jobs).toHaveLength(1);
    await expect(sends.cancel(amaka, s.id)).rejects.toMatchObject({ response: { code: 'ALREADY_GOING' } });
  });

  it('the Atlas team writes to the owner of each business', async () => {
    const t = await templates.save(efe, null, { kind: 'free', name: 'News', subject: 'News for {{business}}', body: '<p>Hello {{name}}, from {{atlas}}</p>' });
    const s = await sends.send(efe, t.id, { audience: 'businesses' });
    await sends.start({ id: s.id });
    for (const j of jobs.filter((x) => x.kind === MAIL_JOB)) await sends.one(j.payload);
    expect(mails.map((m) => [m.from, m.subject, m.html]).sort()).toEqual([[ATLAS, 'News for Chi Foods', '<p>Hello Ada Obi, from Atlas</p>'], [ATLAS, 'News for Eze Foods', '<p>Hello Amaka Eze, from Atlas</p>']]);
    expect(await db.getRepository(MessageSend).countBy({ tenantId: ATLAS })).toBe(1);
    expect(recorded).toEqual(expect.arrayContaining(['template.made', 'template.used', 'template.sent', 'template.send_cancelled', 'template.deleted']));
  });
});
