/**
 * For specs that need a real Postgres (row locks, transactions).
 * Creates the named test database if missing and connects with synchronize + dropSchema,
 * so every run starts empty. It is held until destroy(): a second run at the same time waits instead of emptying it half-way. Connection details come from .env. Never use your real database name.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource, EntitySchema } from 'typeorm';

function env(): Record<string, string> {
  const text = readFileSync(join(__dirname, '../../../.env'), 'utf8');
  return Object.fromEntries(
    text.split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
}

export async function openTestDb(database: string, entities: (Function | EntitySchema)[]): Promise<DataSource> {
  if (!database.startsWith('atlas_test')) throw new Error('Test databases must be named atlas_test...');
  const e = env();
  const conn = { type: 'postgres' as const, host: e.DB_HOST, port: Number(e.DB_PORT), username: e.DB_USERNAME, password: e.DB_PASSWORD };

  const admin = await new DataSource({ ...conn, database: 'postgres' }).initialize();
  const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
  if (!found.length) await admin.query(`CREATE DATABASE "${database}"`).catch((e) => { if (!/already exists|pg_database_datname_index/.test(e.message)) throw e; }); // made by the other run just now
  const held = admin.createQueryRunner();
  await held.query('SELECT pg_advisory_lock(hashtext($1))', [database]);

  const db = await new DataSource({ ...conn, database, entities, synchronize: true, dropSchema: true, extra: { max: 25 } }).initialize();
  const close = db.destroy.bind(db);
  db.destroy = async () => {
    await close();
    await held.release();
    await admin.destroy();
  };
  return db;
}
