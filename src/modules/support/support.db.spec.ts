/** Support against a real Postgres: who sees what, whose turn it is, unread replies and the email. */
import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { TenantSequence } from '../../common/sequences/sequence.entity';
import { SequencesService } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant } from '../auth/entities/tenant.entity';
import { User } from '../auth/entities/user.entity';
import { PlatformAdmin } from '../platform/entities/platform-admin.entity';
import { PlatformRole } from '../platform/entities/platform-role.entity';
import { ListSupportQuery, PlatformSupportQuery } from './dto/support.dto';
import { SupportKind, SupportMessage, SupportRead, SupportRequest } from './support.entity';
import { SupportService } from './support.service';

const query = (x: Partial<PlatformSupportQuery> = {}) => Object.assign(new ListSupportQuery(), x);

describe('Support (real database)', () => {
  jest.setTimeout(60_000);
  let db: DataSource, support: SupportService;
  let bisi: AuthUser, amaka: AuthUser, other: AuthUser, efe: AuthUser;
  const emails: { to: string; subject: string; html: string }[] = [];
  const recorded: string[] = [];
  const ask = { subject: 'Shipment page is empty', kind: SupportKind.PROBLEM, message: 'It shows nothing since morning.' };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_support', [SupportRequest, SupportMessage, SupportRead, TenantSequence, Tenant, User, PlatformAdmin, PlatformRole]);
    const tenant = (name: string) => db.getRepository(Tenant).save({ name, slug: randomUUID(), country: 'NG' });
    const [eze, chi] = [await tenant('Eze Foods'), await tenant('Chi Foods')];
    const user = async (tenantId: string, fullName: string, email: string): Promise<AuthUser> => ({ userId: (await db.getRepository(User).save({ tenantId, fullName, email, passwordHash: 'x' })).id, tenantId, email });
    bisi = await user(eze.id, 'Bisi Adeyemi', 'bisi@eze.example.com');
    amaka = await user(eze.id, 'Amaka Eze', 'amaka@eze.example.com');
    other = await user(chi.id, 'Ada Obi', 'ada@chi.example.com');
    const role = await db.getRepository(PlatformRole).save({ name: 'Support', permissions: ['businesses.enter', 'support.view', 'support.reply'] });
    const admin = await db.getRepository(PlatformAdmin).save({ email: 'efe@atlas.example.com', fullName: 'Efe Okoro', passwordHash: 'x', roleIds: [role.id] });
    efe = { userId: admin.id, tenantId: eze.id, email: admin.email, platform: true };
    const seesAll = [amaka.userId, other.userId, efe.userId];
    const access = { getAccess: async (_t: string, id: string) => new Map((seesAll.includes(id) ? [['billing.manage', 'all']] : []) as [string, 'all'][]) };
    support = new SupportService(
      db, access as any, new SequencesService(db),
      { emailLater: async (_t: string, to: string, subject: string, html: string) => (emails.push({ to, subject, html }), { sent: true }) } as any,
      { record: async (e: any) => void recorded.push(e.action) } as any,
      { get: () => 'http://web' } as any,
    );
  });
  afterAll(async () => db?.destroy());

  it('a question goes to Atlas, the answer comes back unread with an email, and a reply opens it again', async () => {
    const r = await support.create(bisi, ask);
    expect(r).toMatchObject({ number: 'SUP-00001', status: 'open', createdByName: 'Bisi Adeyemi', tenant: 'Eze Foods' });
    expect((await support.unread(bisi, 8)).total).toBe(0);
    expect(await support.summary()).toMatchObject({ open: 1, urgent: 0, newest: [expect.objectContaining({ tenant: 'Eze Foods' })] });

    const answered = await support.replyAsAtlas(efe, r.id, 'Fixed <b>now</b>.\nPlease refresh.');
    expect(answered).toMatchObject({ status: 'answered', messages: [{ side: 'business' }, { side: 'atlas', author: 'Efe Okoro' }] });
    expect(emails).toEqual([{ to: 'bisi@eze.example.com', subject: 'SUP-00001: Atlas replied', html: expect.stringContaining('Fixed &#60;b&#62;now&#60;/b&#62;.<br>Please refresh.') }]);
    expect(await support.unread(bisi, 8)).toMatchObject({ total: 1, rows: [{ id: r.id }] });
    expect((await support.list(bisi, query())).data[0].unread).toBe(true);
    expect((await support.unread(amaka, 8)).total).toBe(0); // not hers, though she may read it

    await support.get(bisi, r.id);
    expect((await support.unread(bisi, 8)).total).toBe(0);
    await support.solve(bisi, r.id);
    await expect(support.solve(bisi, r.id)).rejects.toMatchObject({ response: { code: 'ALREADY_SOLVED' } });
    expect((await support.reply(bisi, r.id, 'It is back.')).status).toBe('open');
    expect(recorded).toEqual(['support.request_sent', 'support.replied', 'support.solved', 'support.replied']);
  });

  it('people see their own, billing.manage sees the business, nobody sees another business', async () => {
    const mine = await support.create(amaka, { ...ask, subject: 'Add a second branch', kind: SupportKind.FEATURE });
    expect((await support.list(bisi, query())).total).toBe(1);
    expect((await support.list(amaka, query())).total).toBe(2);
    expect((await support.list(amaka, query({ q: 'second', kind: SupportKind.FEATURE }))).data).toMatchObject([{ id: mine.id }]);
    expect((await support.list(other, query())).total).toBe(0);
    for (const who of [bisi, other]) {
      await expect(support.get(who, mine.id)).rejects.toThrow(NotFoundException);
      await expect(support.reply(who, mine.id, 'hello')).rejects.toThrow(NotFoundException);
      await expect(support.solve(who, mine.id)).rejects.toThrow(NotFoundException);
    }
  });

  it('Atlas sees every business, waiting and urgent first, and can start a conversation from inside a business', async () => {
    const urgent = await support.create(other, { ...ask, urgent: true });
    const started = await support.create(efe, { ...ask, subject: 'Planned maintenance', kind: SupportKind.QUESTION });
    expect(started).toMatchObject({ status: 'answered', startedBy: 'atlas', createdByName: 'Efe Okoro' });
    expect((await support.unread(amaka, 8)).rows.map((r) => r.id)).toEqual([started.id]);
    expect((await support.unread(bisi, 8)).total).toBe(0);
    // Somebody of Atlas who may only look around can't read or answer for Atlas.
    const looker = await db.getRepository(PlatformAdmin).save({ email: 'sade@atlas.example.com', fullName: 'Sade Bello', passwordHash: 'x' });
    const sade = { ...efe, userId: looker.id };
    for (const no of [() => support.list(sade, query()), () => support.get(sade, started.id), () => support.reply(sade, started.id, 'Hello'), () => support.create(sade, ask)]) await expect(no()).rejects.toMatchObject({ status: 403 });

    const all = await support.listAll(Object.assign(new PlatformSupportQuery(), {}));
    expect(all.total).toBe(4);
    expect(all.data[0]).toMatchObject({ id: urgent.id, tenant: 'Chi Foods' });
    expect(all.data[3].id).toBe(started.id);
    expect((await support.listAll(Object.assign(new PlatformSupportQuery(), { q: 'chi foods' }))).total).toBe(1);
    expect((await support.listAll(Object.assign(new PlatformSupportQuery(), { tenantId: other.tenantId }))).total).toBe(1);
    expect((await support.solveAsAtlas(efe, urgent.id)).status).toBe('solved');
  });
});
