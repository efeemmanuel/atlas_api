/** A backup is made, put back and compared, with real pg_dump, pg_restore and gpg (database atlas_test_backup). */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { BackgroundTimer } from '../common/jobs/job.entity';
import { openTestDb } from '../common/testing/test-db';
import { BackupWatch } from '../modules/platform/backup-watch.service';
import { Notice } from '../modules/notices/notice.entity';
import { PlatformAdmin } from '../modules/platform/entities/platform-admin.entity';
import { Backup, BACKUP } from './backup';

describe('Backups (real database)', () => {
  let db: DataSource, dir: string, env: Record<string, string | undefined>;
  const KEY = 'k'.repeat(40), made: string[] = [], said: string[] = [];
  const backup = (more: object = {}) => new Backup({ env: { ...env, ...more }, say: (x) => void said.push(x) });
  const names = async () => (await db.query(`SELECT datname FROM pg_database WHERE datname LIKE 'atlas_restore_test%' OR datname LIKE 'atlas_test_put_back%'`)).map((x: any) => x.datname);

  beforeAll(async () => {
    db = await openTestDb('atlas_test_backup', [BackgroundTimer, Notice, PlatformAdmin]);
    await db.query(`DROP DATABASE IF EXISTS atlas_test_put_back`);
    await db.query(`DROP TABLE IF EXISTS tenants, users, shipments, migrations`);
    await db.query(`CREATE TABLE tenants (id int, name text); CREATE TABLE users (id int); CREATE TABLE migrations (id int); CREATE TABLE shipments (id int, receiver text, created_at timestamptz)`);
    await db.query(`INSERT INTO tenants VALUES (1, 'Horizon Dispatch'), (2, 'Swift Riders'); INSERT INTO users VALUES (1); INSERT INTO migrations VALUES (1);
                    INSERT INTO shipments SELECT n, 'Adébáyọ̀ ' || n, now() - n * interval '1 minute' FROM generate_series(1, 5000) n`);
    const o = db.options as any;
    dir = mkdtempSync(join(tmpdir(), 'atlas-spec-'));
    env = { DB_HOST: o.host, DB_PORT: String(o.port), DB_USERNAME: o.username, DB_PASSWORD: o.password, DB_NAME: 'atlas_test_backup', BACKUP_KEY: KEY, BACKUP_DIR: dir };
  });
  afterAll(async () => {
    await db.query(`DROP DATABASE IF EXISTS atlas_test_put_back`);
    await db.query(`DROP TABLE IF EXISTS tenants, users, shipments, migrations`);
    await db.destroy();
    rmSync(dir, { recursive: true, force: true });
  });

  it('makes a file nobody can read without the key, and it holds everything', async () => {
    const x = await backup().make();
    made.push(x.file);
    expect(statSync(x.file).mode & 0o777).toBe(0o600);
    const raw = readFileSync(x.file);
    for (const w of ['Horizon', 'Adébáyọ̀', 'shipments', 'PGDMP']) expect(raw.includes(w)).toBe(false);
    expect(await backup().restore(x.file, 'atlas_test_put_back')).toMatchObject({ businesses: 2, people: 1, deliveries: 5000, steps: 1 });
    const back = await new DataSource({ ...(db.options as any), database: 'atlas_test_put_back', entities: [], synchronize: false, dropSchema: false }).initialize();
    const all = `SELECT md5(string_agg(s::text, '|' ORDER BY id)) AS sum FROM shipments s`;
    expect(await back.query(all)).toEqual(await db.query(all));
    await back.destroy();
    expect((await db.query('SELECT last_ok_at IS NOT NULL AS ok, last_error FROM background_timers WHERE name = $1', [BACKUP]))[0]).toEqual({ ok: true, last_error: null });
  });

  it('never writes over a database, and refuses a wrong key or a damaged file before making one', async () => {
    await expect(backup().restore(made[0], 'atlas_test_put_back')).rejects.toThrow('exists already');
    await expect(backup().restore(made[0], 'atlas"; DROP DATABASE x')).rejects.toThrow('Name of the new database');
    await expect(backup({ BACKUP_KEY: 'x'.repeat(40) }).restore(made[0], 'atlas_test_put_back2')).rejects.toThrow('gpg failed');
    const raw = readFileSync(made[0]), cut = join(dir, 'cut.gpg'), bent = join(dir, 'bent.gpg');
    writeFileSync(cut, raw.subarray(0, raw.length - 500));
    raw[Math.floor(raw.length / 2)] ^= 1;
    writeFileSync(bent, raw);
    for (const f of [cut, bent]) await expect(backup().restore(f, 'atlas_test_put_back2')).rejects.toThrow('gpg failed');
    expect(await names()).toEqual(['atlas_test_put_back']);
  });

  it('tests the newest copy by itself and leaves no database behind', async () => {
    expect(await backup().test()).toMatchObject({ file: made[0], deliveries: 5000 });
    expect(await names()).toEqual(['atlas_test_put_back']);
  });

  it('removes old copies only after a new good one, only its own, and never the newest', async () => {
    const old = join(dir, 'atlas-2020-01-01-020000.dump.gpg'), other = join(dir, 'holiday-2020-01-01.zip');
    for (const f of [old, other]) { writeFileSync(f, 'x'); utimesSync(f, 0, 0); }
    await expect(backup({ DB_NAME: 'atlas_test_nowhere' }).make()).rejects.toThrow('pg_dump failed');
    expect(existsSync(old)).toBe(true);
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]);
    const { file } = await backup().make(new Date(Date.now() + 1000));
    expect([existsSync(old), existsSync(other), existsSync(file), existsSync(made[0])]).toEqual([false, true, true, true]);
  });

  it('refuses a weak key, one used for something else, and a server without gpg', async () => {
    await expect(backup({ BACKUP_KEY: 'short' }).make()).rejects.toThrow('at least 32');
    await expect(backup({ INTEGRATIONS_KEY: KEY }).make()).rejects.toThrow('must differ');
    await expect(backup({ BACKUP_DIR: '' }).make()).rejects.toThrow('BACKUP_DIR is missing');
    const path = process.env.PATH;
    process.env.PATH = '';
    try { await expect(backup().make()).rejects.toThrow('is not on this server'); } finally { process.env.PATH = path; }
  });

  it('tells the team once a day while there is no good copy', async () => {
    await db.getRepository(PlatformAdmin).save({ email: 'ada@example.com', fullName: 'Ada Okafor', passwordHash: 'x', active: true } as any);
    let live = 'production';
    const tell = jest.fn(async (t: string, ids: string[], w: any) => void (await db.getRepository(Notice).insert(ids.map((userId) => ({ tenantId: t, userId, title: w.title, detail: w.detail, href: w.href })))));
    const watch = new BackupWatch(db, { get: () => live } as any, { tell } as any, { every: jest.fn() } as any);
    await db.query(`UPDATE background_timers SET last_ok_at = now(), last_error = NULL WHERE name = $1`, [BACKUP]);
    await watch.look();
    expect(tell).not.toHaveBeenCalled();
    await db.query(`UPDATE background_timers SET last_ok_at = now() - interval '27 hours', last_error = 'pg_dump failed: no space' WHERE name = $1`, [BACKUP]);
    live = 'development'; await watch.look();
    expect(tell).not.toHaveBeenCalled();
    live = 'production'; await watch.look(); await watch.look();
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tell.mock.calls[0][2]).toMatchObject({ email: true, detail: expect.stringContaining('no space') });
    await db.query('DELETE FROM notices'); await db.query('DELETE FROM background_timers');
    await watch.look();
    expect(tell.mock.calls[1][2].detail).toBe('There has never been one.');
  });
});
