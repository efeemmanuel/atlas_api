/**
 * JobsService: work done outside a request, with retries. It lives in Postgres, so it needs no other server and can be saved in the
 * same transaction as the change it follows.
 *
 *   handle   says how a kind of job is done (in a module's onModuleInit)
 *   add      asks for one. With a manager it is saved, or rolled back, together with that transaction.
 *   every    work that repeats. One server at a time does it.
 *
 * A job may run more than once (a server can stop just before it notes that it finished), so a handler must cope with that.
 * `run.interrupted` says the last try never reported back.
 */
import { markOutside } from '../database/retry';
import { BeforeApplicationShutdown, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';

const POLL_MS = 1000;
const AT_ONCE = 8;
const LEASE_SECONDS = 60;
const STOP_WAIT_MS = 10_000;
const KEEP_FAILED_DAYS = 30;
/** Seconds before each next try. A job is tried once more than there are waits. */
export const WAITS = [15, 60, 300, 1800, 7200];

/** Thrown by a handler when trying again can't help. */
export class GiveUp extends Error {}

export interface JobRun { id: string; tries: number; interrupted: boolean }
type Handler = (payload: any, run: JobRun) => Promise<unknown>;
export interface HandleOptions {
  waits?: number[];
  /** Told once, when the job has failed for good. */
  gaveUp?: (payload: any, reason: string) => Promise<unknown>;
}
export interface AddOptions { tenantId?: string | null; key?: string; inSeconds?: number; manager?: EntityManager }
interface Claimed { id: string; kind: string; payload: unknown; tries: number; interrupted: boolean }

const reasonOf = (e: unknown) => ((e as Error)?.message || String(e)).slice(0, 500);

@Injectable()
export class JobsService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(JobsService.name);
  private readonly handlers = new Map<string, HandleOptions & { run: Handler }>();
  private readonly timers = new Map<string, { ms: number; run: () => Promise<unknown> }>();
  private readonly running = new Set<Promise<void>>();
  private loop?: NodeJS.Timeout;
  private polling: Promise<void> | null = null;
  private stopping = false;
  private started = false;

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}

  handle(kind: string, run: Handler, options: HandleOptions = {}) {
    if (this.handlers.has(kind)) throw new Error(`Two handlers for the job "${kind}"`);
    this.handlers.set(kind, { ...options, run });
  }

  every(name: string, ms: number, run: () => Promise<unknown>) {
    if (this.timers.has(name)) throw new Error(`Two timers called "${name}"`);
    this.timers.set(name, { ms, run });
  }

  /** False when the same work (the same key) is already waiting or running. */
  async add(kind: string, payload: Record<string, unknown>, o: AddOptions = {}): Promise<boolean> {
    if (!o.manager) markOutside();
    const added: unknown[] = await (o.manager ?? this.db.manager).query(
      `INSERT INTO background_jobs (kind, payload, tenant_id, key, run_at) VALUES ($1, $2, $3, $4, now() + $5::float8 * interval '1 second')
       ON CONFLICT (key) WHERE key IS NOT NULL AND status <> 'failed' DO NOTHING RETURNING id`,
      [kind, JSON.stringify(payload), o.tenantId ?? null, o.key ?? null, o.inSeconds ?? 0],
    );
    if (this.started && !o.manager && !o.inSeconds) void this.poll();
    return added.length > 0;
  }

  // ================================================================ the worker

  async onApplicationBootstrap() {
    if (this.config.get('NODE_ENV') === 'test') return;
    await this.setTimers();
    this.started = true;
    this.loop = setInterval(() => void this.poll(), POLL_MS);
  }

  /** Takes nothing new, and lets what is running finish. What doesn't is taken over later, here or on another server. */
  async beforeApplicationShutdown() {
    this.stopping = true;
    if (this.loop) clearInterval(this.loop);
    await this.polling;
    if (!this.running.size) return;
    let late: NodeJS.Timeout;
    await Promise.race([Promise.all(this.running), new Promise((r) => (late = setTimeout(r, STOP_WAIT_MS)))]);
    clearTimeout(late!);
  }

  /** A new timer first runs within a minute; one that is known keeps the time it was due. */
  async setTimers() {
    for (const [name, { ms }] of this.timers) {
      await this.db.query(
        `INSERT INTO background_timers (name, every_ms, next_at) VALUES ($1, $2::int, now() + least($2::int, 60000) * interval '1 millisecond')
         ON CONFLICT (name) DO UPDATE SET every_ms = excluded.every_ms, next_at = least(background_timers.next_at, now() + excluded.every_ms * interval '1 millisecond')`,
        [name, ms],
      );
    }
  }

  /** Starts whatever is due, without waiting for it. */
  poll(): Promise<void> {
    this.polling ??= this.take()
      .catch((e) => this.logger.error(`Looking for background work failed: ${reasonOf(e)}`))
      .finally(() => (this.polling = null));
    return this.polling;
  }

  /** For tests: does everything that is due, and waits for it. */
  async drain() {
    for (;;) {
      await this.poll();
      if (!this.running.size) return;
      await Promise.all(this.running);
    }
  }

  private async take() {
    if (this.stopping) return;
    const due: { name: string }[] = this.timers.size
      ? (await this.db.query(
          `UPDATE background_timers SET next_at = now() + every_ms * interval '1 millisecond', locked_until = now() + $2 * interval '1 second'
            WHERE name = ANY($1) AND next_at <= now() AND (locked_until IS NULL OR locked_until < now()) RETURNING name`,
          [[...this.timers.keys()], LEASE_SECONDS],
        ))[0]
      : [];
    for (const { name } of due) this.track(this.runTimer(name));

    const room = AT_ONCE - this.running.size;
    if (room <= 0 || !this.handlers.size) return;
    const [jobs]: [Claimed[]] = await this.db.query(
      `UPDATE background_jobs j SET status = 'running', tries = j.tries + 1, locked_until = now() + $3 * interval '1 second'
         FROM (SELECT id, status FROM background_jobs
                WHERE kind = ANY($1) AND ((status = 'waiting' AND run_at <= now()) OR (status = 'running' AND locked_until < now()))
                ORDER BY run_at LIMIT $2 FOR UPDATE SKIP LOCKED) d
        WHERE j.id = d.id RETURNING j.id, j.kind, j.payload, j.tries, d.status = 'running' AS interrupted`,
      [[...this.handlers.keys()], room, LEASE_SECONDS],
    );
    for (const j of jobs) this.track(this.runJob(j));
  }

  private track(work: Promise<void>) {
    const p: Promise<void> = work.catch((e) => this.logger.error(`Background work could not be noted: ${reasonOf(e)}`)).finally(() => this.running.delete(p));
    this.running.add(p);
  }

  private async runJob(j: Claimed) {
    const h = this.handlers.get(j.kind)!;
    // `tries` proves the job is still ours: another server that took over has raised it.
    const mine = "id = $1 AND tries = $2 AND status = 'running'";
    const waits = h.waits ?? WAITS;
    const stopLease = this.keepLease(`UPDATE background_jobs SET locked_until = now() + $3 * interval '1 second' WHERE ${mine}`, [j.id, j.tries]);
    try {
      // It has brought down its server on every try: stop, or it goes on doing so.
      if (j.tries > waits.length + 1) throw new GiveUp('The server stopped each time this was tried.');
      await h.run(j.payload, { id: j.id, tries: j.tries, interrupted: j.interrupted });
      await this.db.query(`DELETE FROM background_jobs WHERE ${mine}`, [j.id, j.tries]);
    } catch (e) {
      const reason = reasonOf(e);
      const wait = e instanceof GiveUp ? undefined : waits[j.tries - 1];
      if (wait !== undefined) {
        // Up to a fifth later, so work that failed together doesn't all come back together.
        await this.db.query(`UPDATE background_jobs SET status = 'waiting', locked_until = NULL, last_error = $3, run_at = now() + $4::float8 * interval '1 second' WHERE ${mine}`, [j.id, j.tries, reason, wait * (1 + Math.random() / 5)]);
        return;
      }
      const [, gone] = await this.db.query(`UPDATE background_jobs SET status = 'failed', locked_until = NULL, last_error = $3, run_at = now() WHERE ${mine}`, [j.id, j.tries, reason]);
      if (!gone) return;
      this.logger.error(`Job ${j.kind} ${j.id} failed for good after ${j.tries} tries: ${reason}`);
      await h.gaveUp?.(j.payload, reason);
    } finally {
      stopLease();
    }
  }

  private async runTimer(name: string) {
    const stopLease = this.keepLease(`UPDATE background_timers SET locked_until = now() + $2 * interval '1 second' WHERE name = $1`, [name]);
    let error: string | null = null;
    try {
      await this.timers.get(name)!.run();
    } catch (e) {
      error = reasonOf(e);
      this.logger.error(`"${name}" failed: ${error}`);
    } finally {
      stopLease();
    }
    await this.db.query(`UPDATE background_timers SET locked_until = NULL, last_error = $2::text, last_ok_at = CASE WHEN $2::text IS NULL THEN now() ELSE last_ok_at END WHERE name = $1`, [name, error]);
  }

  private keepLease(sql: string, params: unknown[]) {
    const t = setInterval(() => void this.db.query(sql, [...params, LEASE_SECONDS]).catch(() => undefined), (LEASE_SECONDS * 1000) / 3);
    return () => clearInterval(t);
  }

  /** Forgets old failures. */
  async tidy() {
    await this.db.query(`DELETE FROM background_jobs WHERE status = 'failed' AND run_at < now() - $1 * interval '1 day'`, [KEEP_FAILED_DAYS]);
  }
}
