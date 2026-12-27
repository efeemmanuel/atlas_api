import { DataSource } from 'typeorm';
import { openTestDb } from '../testing/test-db';
import { markOutside, retryingTransactions } from './retry';

/** Two transactions take the same two rows in opposite order: Postgres stops one with 40P01. Atlas tries it again. */
describe('Deadlocks are tried again (real database)', () => {
  let db: DataSource;
  beforeAll(async () => {
    db = retryingTransactions(await openTestDb('atlas_test_deadlocks', []));
    await db.query('CREATE TABLE pair (id int PRIMARY KEY, n int NOT NULL DEFAULT 0)');
  });
  afterAll(() => db?.destroy());
  beforeEach(() => db.query('TRUNCATE pair; INSERT INTO pair (id) VALUES (1), (2)'));

  const crossing = (first: number, second: number, outside = false) =>
    db.transaction(async (m) => {
      await m.query('UPDATE pair SET n = n + 1 WHERE id = $1', [first]);
      if (outside) markOutside();
      await new Promise((r) => setTimeout(r, 150)); // both hold their first row now
      await m.query('UPDATE pair SET n = n + 1 WHERE id = $1', [second]);
    });

  it('both get through, and every change counts once', async () => {
    for (let round = 0; round < 5; round++) await Promise.all([crossing(1, 2), crossing(2, 1)]);
    expect(await db.query('SELECT id, n FROM pair ORDER BY id')).toEqual([{ id: 1, n: 10 }, { id: 2, n: 10 }]);
  });

  it('after something outside the database, it is not done twice: 409 try again', async () => {
    const got = await Promise.allSettled([crossing(1, 2, true), crossing(2, 1, true)]);
    const refused = got.filter((g) => g.status === 'rejected').map((g) => (g as PromiseRejectedResult).reason.response?.code);
    expect(refused).toEqual(['TRY_AGAIN']);
    // The refused one was taken back whole: one transaction's two changes, nothing else.
    expect(await db.query('SELECT sum(n)::int AS n FROM pair')).toEqual([{ n: 2 }]);
  });

  it('other errors are not tried again', async () => {
    let runs = 0;
    await expect(db.transaction(async (m) => { runs++; await m.query('SELECT 1/0'); })).rejects.toThrow();
    expect(runs).toBe(1);
  });
});
