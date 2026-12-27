/**
 * A copy of the whole database, locked with a password, and putting one back. Uses pg_dump, pg_restore and gpg, which must be on the
 * server: a copy can also be opened without Atlas (gpg --decrypt <file> | pg_restore ...).
 *   make      one file in BACKUP_DIR. Read back to be sure it opens; only then are old ones removed
 *   restore   into a new database. It never touches one that exists
 *   test      puts the newest copy in a database of its own, looks whether it holds what it should, and removes that database
 * The password goes to gpg through a pipe of its own, and the one of the database through the environment: neither shows in the list of programs.
 */
import { ChildProcess, spawn } from 'child_process';
import { chmod, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Readable, Writable } from 'stream';
import { DataSource } from 'typeorm';

export interface BackupOptions { env: Record<string, string | undefined>; say?: (line: string) => void }
export interface Copy { file: string; bytes: number }
export interface Held { businesses: number; people: number; deliveries: number; lastDelivery: Date | null; steps: number }

const NAME = /^atlas-\d{4}-\d{2}-\d{2}-\d{6}\.dump\.gpg$/;
const DAY = 86_400_000;
const LEAST = 32;
/** The row in background_timers that says when the last good copy was made (read by BackupWatch). */
export const BACKUP = 'backup';

const need = (env: BackupOptions['env'], k: string) => {
  const v = env[k]?.trim();
  if (!v) throw new Error(`${k} is missing in .env.`);
  return v;
};
function password(env: BackupOptions['env']) {
  const key = need(env, 'BACKUP_KEY');
  if (key.length < LEAST || key.includes('change-me')) throw new Error(`BACKUP_KEY must be a random text of at least ${LEAST} characters (openssl rand -hex 32).`);
  for (const k of ['JWT_ACCESS_SECRET', 'INTEGRATIONS_KEY', 'DELIVERY_CODE_KEY']) if (env[k] === key) throw new Error(`BACKUP_KEY and ${k} must differ.`);
  return key;
}

/** What the programs of Postgres need to reach the database, the same as Atlas itself (app.module.ts). */
async function postgres(env: BackupOptions['env'], scratch: string, database = need(env, 'DB_NAME')) {
  const out: NodeJS.ProcessEnv = { ...process.env, PGHOST: need(env, 'DB_HOST'), PGPORT: need(env, 'DB_PORT'), PGUSER: need(env, 'DB_USERNAME'), PGPASSWORD: need(env, 'DB_PASSWORD'), PGDATABASE: database, PGCONNECT_TIMEOUT: '15' };
  if (env.DB_SSL !== 'true') return out;
  const ca = join(scratch, 'ca.pem');
  if (env.DB_SSL_CA) await writeFile(ca, env.DB_SSL_CA.replace(/\\n/g, '\n'), { mode: 0o600 });
  return { ...out, PGSSLMODE: 'verify-full', PGSSLROOTCERT: env.DB_SSL_CA ? ca : 'system' };
}
const connect = (env: BackupOptions['env'], database = need(env, 'DB_NAME')) =>
  new DataSource({
    type: 'postgres', host: need(env, 'DB_HOST'), port: Number(need(env, 'DB_PORT')), username: need(env, 'DB_USERNAME'), password: need(env, 'DB_PASSWORD'), database, connectTimeoutMS: 15_000,
    ssl: env.DB_SSL === 'true' && { rejectUnauthorized: true, ...(env.DB_SSL_CA && { ca: env.DB_SSL_CA.replace(/\\n/g, '\n') }) },
  }).initialize();

/** Ends when the program does; not zero is an error with its own last words. */
function ended(name: string, p: ChildProcess): Promise<void> {
  let words = '';
  p.stderr?.on('data', (b) => (words = (words + b).slice(-2000)));
  return new Promise((ok, no) => {
    p.on('error', (e: NodeJS.ErrnoException) => no(new Error(e.code === 'ENOENT' ? `${name} is not on this server. Install it first (see GO-LIVE.md).` : `${name}: ${e.message}`)));
    p.on('close', (code) => (code === 0 ? ok() : no(new Error(`${name} failed: ${words.trim() || `code ${code}`}`))));
  });
}
/** One program into the other. When one of them stops, the other is stopped too, and the first reason is the one that is told. */
async function chain(a: { name: string; p: ChildProcess }, b: { name: string; p: ChildProcess }) {
  const quiet = () => undefined; // a closed pipe: the reason comes from the program itself
  a.p.stdout!.on('error', quiet);
  b.p.stdin!.on('error', quiet);
  a.p.stdout!.pipe(b.p.stdin!);
  const [x, y] = await Promise.allSettled([ended(a.name, a.p).catch((e) => { b.p.kill(); throw e; }), ended(b.name, b.p).catch((e) => { a.p.kill(); throw e; })]);
  const said = [x, y].filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason as Error);
  if (said.length) throw said.find((e) => !/code null$/.test(e.message)) ?? said[0];
}

export class Backup {
  private readonly env: BackupOptions['env'];
  private readonly say: (line: string) => void;
  constructor(o: BackupOptions) {
    this.env = o.env;
    this.say = o.say ?? (() => undefined);
  }

  /** gpg with a home of its own, so it needs and leaves nothing on the server. */
  private gpg(scratch: string, args: string[], stdout: 'pipe' | 'ignore') {
    const p = spawn('gpg', ['--homedir', scratch, '--batch', '--quiet', '--no-tty', '--pinentry-mode', 'loopback', '--passphrase-fd', '3', ...args], { stdio: ['pipe', stdout, 'pipe', 'pipe'] });
    const pass = p.stdio[3] as Writable;
    pass.on('error', () => undefined);
    pass.end(password(this.env));
    return { name: 'gpg', p };
  }
  private async inScratch<T>(work: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'atlas-backup-')); // only this user can read it
    try {
      return await work(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async make(now = new Date()): Promise<Copy> {
    const dir = need(this.env, 'BACKUP_DIR');
    password(this.env);
    const file = join(dir, `atlas-${now.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '')}.dump.gpg`), unfinished = `${file}.part`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await this.inScratch(async (scratch) => {
        const dump = spawn('pg_dump', ['--format=custom', '--no-owner', '--no-privileges'], { env: await postgres(this.env, scratch), stdio: ['ignore', 'pipe', 'pipe'] });
        // Already made small by pg_dump.
        await chain({ name: 'pg_dump', p: dump }, this.gpg(scratch, ['--symmetric', '--cipher-algo', 'AES256', '--compress-algo', 'none', '--output', unfinished], 'ignore'));
        await this.opens(scratch, unfinished);
      });
      await chmod(unfinished, 0o600);
      await rename(unfinished, file);
    } catch (e) {
      await rm(unfinished, { force: true });
      await this.note((e as Error).message);
      throw e;
    }
    await this.note(null);
    await this.tidy(dir, now);
    return { file, bytes: (await stat(file)).size };
  }

  /** gpg says so when even one letter was changed or the end is missing; pg_restore reads what is in it. */
  private async opens(scratch: string, file: string) {
    const all = this.gpg(scratch, ['--decrypt', file], 'pipe');
    (all.p.stdout as Readable).resume();
    await ended('gpg', all.p);
  }

  async list(): Promise<string[]> {
    const dir = need(this.env, 'BACKUP_DIR');
    return (await readdir(dir).catch(() => [] as string[])).filter((f) => NAME.test(f)).sort().map((f) => join(dir, f));
  }
  /** Only files with our own kind of name, and never the newest. */
  private async tidy(dir: string, now: Date) {
    const days = Number(this.env.BACKUP_KEEP_DAYS || 30);
    if (!(days >= 1)) return;
    for (const f of (await this.list()).slice(0, -1)) {
      const [y, m, d] = f.slice(dir.length).match(/\d{4}-\d{2}-\d{2}/)![0].split('-').map(Number);
      if (now.getTime() - Date.UTC(y, m - 1, d) > days * DAY) await rm(f);
    }
  }

  /** Atlas itself reads this, and tells its team when there is no good copy of the last day. */
  private async note(wrong: string | null) {
    try {
      const c = await connect(this.env);
      try {
        await c.query(
          `INSERT INTO background_timers (name, every_ms, next_at, last_ok_at, last_error) VALUES ($1, ${DAY}, now() + interval '1 day', CASE WHEN $2::text IS NULL THEN now() END, $2)
           ON CONFLICT (name) DO UPDATE SET next_at = excluded.next_at, last_ok_at = coalesce(excluded.last_ok_at, background_timers.last_ok_at), last_error = excluded.last_error`, [BACKUP, wrong?.slice(0, 500) ?? null]);
      } finally {
        await c.destroy();
      }
    } catch (e) {
      this.say(`Could not note it in the database: ${(e as Error).message}`);
    }
  }

  async restore(file: string, database: string): Promise<Held> {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(database)) throw new Error('Name of the new database: small letters, numbers and _ only.');
    await stat(file).catch(() => { throw new Error(`There is no file ${file}.`); });
    await this.inScratch((scratch) => this.opens(scratch, file)); // before anything is made
    const admin = await connect(this.env, 'postgres');
    try {
      if ((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database])).length) throw new Error(`The database ${database} exists already. Choose a new name: nothing is ever written over.`);
      await admin.query(`CREATE DATABASE "${database}"`);
      try {
        await this.inScratch(async (scratch) => {
          const into = spawn('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', '--dbname', database], { env: await postgres(this.env, scratch, database), stdio: ['pipe', 'ignore', 'pipe'] });
          await chain(this.gpg(scratch, ['--decrypt', file], 'pipe'), { name: 'pg_restore', p: into });
        });
        return await this.held(database);
      } catch (e) {
        await admin.query(`DROP DATABASE "${database}"`); // made here a moment ago, and only half filled
        throw e;
      }
    } finally {
      await admin.destroy();
    }
  }

  private async held(database: string): Promise<Held> {
    const c = await connect(this.env, database);
    try {
      const [x] = await c.query(
        `SELECT (SELECT count(*)::int FROM tenants) AS businesses, (SELECT count(*)::int FROM users) AS people, (SELECT count(*)::int FROM shipments) AS deliveries,
                (SELECT max(created_at) FROM shipments) AS "lastDelivery", (SELECT count(*)::int FROM migrations) AS steps`);
      return x;
    } finally {
      await c.destroy();
    }
  }

  async test(): Promise<Held & { file: string }> {
    const file = (await this.list()).pop();
    if (!file) throw new Error('There is no copy to test yet.');
    const name = `atlas_restore_test_${Date.now()}`, held = await this.restore(file, name);
    const admin = await connect(this.env, 'postgres');
    try {
      await admin.query(`DROP DATABASE "${name}"`);
    } finally {
      await admin.destroy();
    }
    if (!held.steps) throw new Error('The copy opens but holds no tables of Atlas.');
    return { ...held, file };
  }
}
