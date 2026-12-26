/** Tick boxes and the record of them, against a real Postgres database (atlas_test_consent, emptied on every run). */
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { Consent, CONSENT_ENTITIES } from './consent.entity';
import { ConsentService } from './consent.service';

jest.setTimeout(60_000);
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`;
const T = id(0xaa), OTHER = id(0xab);
const amaka = { userId: id(1), tenantId: T, email: 'amaka@ezefoods.example.com' }, tunde = { userId: id(2), tenantId: OTHER, email: 'tunde@bello.example.com' };
const ngozi = { userId: id(9), tenantId: T, email: 'ngozi@atlas.example.com', platform: true as const };
const code = (p: Promise<unknown>) => p.then(() => null, (e) => e?.getResponse?.()?.code);

describe('Consent (real database)', () => {
  let db: DataSource, consent: ConsentService;
  const audit = { record: jest.fn(async () => undefined) };

  beforeAll(async () => {
    db = await openTestDb('atlas_test_consent', CONSENT_ENTITIES);
    await db.query(`DROP TABLE IF EXISTS users, tenants, platform_admins, delivery_links, shipments CASCADE`);
    await db.query(`CREATE TABLE users (id uuid, tenant_id uuid, full_name text)`);
    await db.query(`CREATE TABLE tenants (id uuid, name text)`);
    await db.query(`CREATE TABLE platform_admins (id uuid, full_name text)`);
    await db.query(`CREATE TABLE delivery_links (id uuid, shipment_id uuid)`);
    await db.query(`CREATE TABLE shipments (id uuid, number text)`);
    await db.query(`INSERT INTO users VALUES ($1,$3,'Amaka Eze'), ($2,$4,'Tunde Bello')`, [amaka.userId, tunde.userId, T, OTHER]);
    await db.query(`INSERT INTO tenants VALUES ($1,'Eze Foods'), ($2,'Bello Haulage')`, [T, OTHER]);
    await db.query(`INSERT INTO platform_admins VALUES ($1,'Ngozi Obi')`, [ngozi.userId]);
    consent = new ConsentService(db, audit as any);
  });
  afterAll(() => db?.destroy());

  const publish = (after: number, body = 'Your business follows its goods with Atlas.') => consent.publish(ngozi, 'terms', { title: 'Terms', body, note: 'Clearer words', after });

  it('asks nobody for the terms until the Atlas team puts them in use, then everybody once per version', async () => {
    expect(await consent.mine(amaka, 'terms')).toEqual({ words: null, ask: false });
    await publish(0);
    expect(await consent.mine(amaka, 'terms')).toMatchObject({ ask: true, words: { version: 1, title: 'Terms' } });
    expect(await consent.agree(amaka, 'terms', 1)).toMatchObject({ ask: false, words: { version: 1 } });
    await consent.agree(amaka, 'terms', 1);
    expect(await db.getRepository(Consent).countBy({ userId: amaka.userId })).toBe(1);
    expect((await consent.mine(tunde, 'terms')).ask).toBe(true);

    await publish(1);
    expect(await consent.mine(amaka, 'terms')).toMatchObject({ ask: true, words: { version: 2 } });
    expect(await code(consent.agree(amaka, 'terms', 1))).toBe('CONSENT_CHANGED');
    await consent.agree(amaka, 'terms', 2);
  });

  it('never lets the Atlas team agree for somebody, and never asks them', async () => {
    expect((await consent.mine(ngozi, 'terms')).ask).toBe(false);
    expect(await code(consent.agree(ngozi, 'terms', 2))).toBe('NOT_FOR_YOU');
  });

  it('two people writing at once: the second one hears it', async () => {
    const tries = await Promise.all([code(publish(2)), code(publish(2))]);
    expect(tries.sort()).toEqual(['CONSENT_CHANGED', null].sort());
    expect(await code(publish(1))).toBe('CONSENT_CHANGED');
  });

  it('shows every version with how many agreed, and who they are', async () => {
    const [terms, location] = await consent.texts();
    expect(terms.versions.map((v: any) => [v.version, v.agreed, v.by])).toEqual([[3, 0, 'Ngozi Obi'], [2, 1, 'Ngozi Obi'], [1, 1, 'Ngozi Obi']]);
    expect(location.versions).toEqual([expect.objectContaining({ version: 0, agreed: 0 })]);
    expect(await consent.agreed({ page: 1, limit: 20, q: 'eze' })).toMatchObject({ total: 2, data: [{ name: 'Amaka Eze', business: 'Eze Foods', version: 2 }, { version: 1 }] });
    expect((await consent.agreed({ page: 1, limit: 20, kind: 'location' })).total).toBe(0);
    const file = await consent.export(ngozi, { format: 'csv' });
    expect(file.buffer.toString()).toContain('Amaka Eze,Eze Foods,Terms and privacy,2');
  });
});
