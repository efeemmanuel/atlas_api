import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { openTestDb } from '../testing/test-db';
import { BackgroundJob, BackgroundTimer } from './job.entity';
import { GiveUp, JobsService } from './jobs.service';

describe('Background work (real database)', () => {
  let db: DataSource, jobs: JobsService;
  const server = () => new JobsService(db, { get: () => 'test' } as any);
  const rows = () => db.getRepository(BackgroundJob).find({ order: { createdAt: 'ASC' } });
  const due = () => db.query(`UPDATE background_jobs SET run_at = now() - interval '1 second' WHERE status = 'waiting'`);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    db = await openTestDb('atlas_test_jobs', [BackgroundJob, BackgroundTimer]);
  });
  beforeEach(async () => {
    await db.query('TRUNCATE background_jobs, background_timers');
    jobs = server();
  });
  afterAll(() => db?.destroy());

  it('does a job once, with what it was given, and removes it', async () => {
    const got: unknown[] = [];
    jobs.handle('greet', async (p, run) => got.push([p, run.tries, run.interrupted]));
    await jobs.add('greet', { name: 'Ngozi' });
    await jobs.drain();
    expect(got).toEqual([[{ name: 'Ngozi' }, 1, false]]);
    expect(await rows()).toEqual([]);
  });

  it('is saved, or not, together with the change it follows', async () => {
    await db.transaction(async (m) => {
      await jobs.add('greet', {}, { manager: m });
      throw new Error('no');
    }).catch(() => undefined);
    expect(await rows()).toHaveLength(0);
    await db.transaction((m) => jobs.add('greet', {}, { manager: m }));
    expect(await rows()).toHaveLength(1);
  });

  it('keeps the same work only once until it is done', async () => {
    expect([await jobs.add('greet', {}, { key: 'a' }), await jobs.add('greet', {}, { key: 'a' }), await jobs.add('greet', {}, { key: 'b' })]).toEqual([true, false, true]);
    jobs.handle('greet', async () => null);
    await jobs.drain();
    expect(await jobs.add('greet', {}, { key: 'a' })).toBe(true);
  });

  it('waits longer after each failure, then gives up and says so once', async () => {
    const gaveUp = jest.fn();
    jobs.handle('post', async () => { throw new Error('away'); }, { waits: [10, 100], gaveUp });
    await jobs.add('post', { id: 7 }, { key: 'k' });
    for (const [tries, wait] of [[1, 10], [2, 100]]) {
      await jobs.drain();
      const [r] = await rows();
      expect(r).toMatchObject({ status: 'waiting', tries, lastError: 'away' });
      const seconds = (r.runAt.getTime() - Date.now()) / 1000;
      expect(seconds).toBeGreaterThan(wait - 2);
      expect(seconds).toBeLessThan(wait * 1.2 + 1);
      await jobs.drain(); // not due yet
      expect((await rows())[0].tries).toBe(tries);
      await due();
    }
    await jobs.drain();
    expect((await rows())[0]).toMatchObject({ status: 'failed', tries: 3 });
    expect(gaveUp.mock.calls).toEqual([[{ id: 7 }, 'away']]);
    expect(await jobs.add('post', {}, { key: 'k' })).toBe(true); // a failed one doesn't stand in the way
  });

  it('stops at once when trying again cannot help', async () => {
    jobs.handle('post', async () => { throw new GiveUp('wrong key'); });
    await jobs.add('post', {});
    await jobs.drain();
    expect((await rows())[0]).toMatchObject({ status: 'failed', tries: 1, lastError: 'wrong key' });
  });

  it('several servers share the work without doing any of it twice', async () => {
    const done: number[] = [];
    const servers = [server(), server(), server()];
    for (const s of servers) s.handle('n', async (p) => { await wait(5); done.push(p.n); });
    for (let n = 0; n < 60; n++) await jobs.add('n', { n });
    await Promise.all(servers.map((s) => s.drain()));
    expect(done.sort((a, b) => a - b)).toEqual([...Array(60).keys()]);
  });

  it('takes over from a server that stopped, and the old one can no longer change it', async () => {
    let release!: () => void;
    const slow = server();
    slow.handle('n', () => new Promise<void>((r) => (release = r)));
    await jobs.add('n', {});
    await slow.poll();
    const other = server();
    const seen: boolean[] = [];
    other.handle('n', async (_p, run) => { seen.push(run.interrupted); throw new Error('later'); });
    await other.drain();
    expect(seen).toEqual([]); // still held
    await db.query(`UPDATE background_jobs SET locked_until = now() - interval '1 second'`);
    await other.drain();
    expect(seen).toEqual([true]);
    release();
    await wait(50);
    expect((await rows())[0]).toMatchObject({ status: 'waiting', tries: 2 });
  });

  it('gives up on a job that brings its server down every time', async () => {
    const run = jest.fn();
    jobs.handle('n', run, { waits: [1] });
    await jobs.add('n', {});
    await db.query(`UPDATE background_jobs SET status = 'running', tries = 2, locked_until = now() - interval '1 second'`);
    await jobs.drain();
    expect(run).not.toHaveBeenCalled();
    expect((await rows())[0].status).toBe('failed');
  });

  it('a timer runs on one server at a time, keeps its hour over a restart, and survives a failure', async () => {
    let ran = 0;
    const start = async () => {
      const s = server();
      s.every('tick', 3_600_000, async () => { ran++; if (ran === 1) throw new Error('once'); });
      await s.setTimers();
      return s;
    };
    const [a, b] = [await start(), await start()];
    await Promise.all([a.drain(), b.drain()]);
    expect(ran).toBe(0); // first due within a minute
    const now = () => db.query(`UPDATE background_timers SET next_at = now()`);
    await now();
    await Promise.all([a.drain(), b.drain()]);
    expect(ran).toBe(1);
    const timer = async () => (await db.getRepository(BackgroundTimer).findOneByOrFail({ name: 'tick' }));
    expect(await timer()).toMatchObject({ lastError: 'once', lastOkAt: null, lockedUntil: null });
    const next = (await timer()).nextAt;
    await start();
    expect((await timer()).nextAt).toEqual(next);
    await now();
    await a.drain();
    expect(ran).toBe(2);
    expect(await timer()).toMatchObject({ lastError: null, lastOkAt: expect.any(Date) });
  });

  it('takes nothing new while the server stops, and lets the rest finish', async () => {
    let finished = false;
    jobs.handle('n', async () => { await wait(80); finished = true; });
    await jobs.add('n', {});
    await jobs.poll();
    await jobs.beforeApplicationShutdown();
    expect(finished).toBe(true);
    await jobs.add('n', {});
    await jobs.poll();
    expect((await rows())[0].status).toBe('waiting');
  });
});
