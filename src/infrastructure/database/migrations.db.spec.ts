/**
 * The saved steps (migrations) against the tables the code expects. Fails when an entity changed and nobody made a step for it:
 * npm run migration:generate -- src/infrastructure/database/migrations/<WhatChanges>
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';

const SRC = join(__dirname, '../..');
const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, '/')).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));
const load = (names: string[]) => names.flatMap((f) => Object.values(require(join(SRC, f)) as object).filter((x): x is Function => typeof x === 'function'));

describe('Migrations (real database)', () => {
  let db: DataSource;
  afterAll(async () => db?.destroy());

  it('every table is in an .entity.ts file, where the steps are made from', () => {
    expect(files.filter((f) => !f.endsWith('.entity.ts') && /^@Entity\(/m.test(readFileSync(join(SRC, f), 'utf8')))).toEqual([]);
  });

  it('an empty database gets exactly the tables the code expects, and the last step can be taken back', async () => {
    const empty = await openTestDb('atlas_test_migrations', []);
    const conn = empty.options;
    await empty.destroy();
    db = await new DataSource({
      ...conn, synchronize: false, dropSchema: false, entities: load(files.filter((f) => f.endsWith('.entity.ts'))), migrations: load(files.filter((f) => f.includes('/migrations/'))),
    } as typeof conn).initialize();
    const missing = async () => (await db.driver.createSchemaBuilder().log()).upQueries.map((q) => q.query);
    expect((await db.runMigrations()).length).toBeGreaterThan(0);
    expect(await missing()).toEqual([]);
    await db.undoLastMigration();
    await db.runMigrations();
    expect(await missing()).toEqual([]);
  }, 60_000);
});
