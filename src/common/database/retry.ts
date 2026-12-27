/**
 * Deadlocks (40P01) and transactions Postgres couldn't keep in order (40001): the whole transaction is tried again, at most 3 more times, after
 * a short random wait, so two people pressing at once both get through instead of one seeing a crash.
 * Only when nothing outside the database happened inside it: an email, SMS or provider call, or a job or audit line written apart from the
 * transaction, would happen twice. Then the answer is 409 "try again", and the person presses again.
 * Every transaction of Atlas goes through here: the database connection is made with `retryingTransactions` (app.module.ts).
 */
import { ConflictException } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';

export const RETRY_CODES = ['40P01', '40001'];
const MORE_TRIES = 3;

const scope = new AsyncLocalStorage<{ outside: boolean }>();

/** Call before anything a transaction can't take back: a call to another service, or a write apart from the transaction. */
export function markOutside() {
  const s = scope.getStore();
  if (s) s.outside = true;
}

export const isRetryable = (e: unknown) =>
  e instanceof QueryFailedError && RETRY_CODES.includes(String((e.driverError as { code?: string })?.code ?? ''));

export const tryAgain = () => new ConflictException({ code: 'TRY_AGAIN', message: 'Somebody else was saving the same thing at that moment. Try again.' });

const pause = () => new Promise((r) => setTimeout(r, 20 + Math.random() * 80));

type Run = (...a: unknown[]) => Promise<unknown>;

export function retryingTransactions(db: DataSource): DataSource {
  const manager = db.manager as EntityManager & { transaction: Run };
  const plain = manager.transaction.bind(manager) as Run;
  manager.transaction = async (...args: unknown[]) => {
    const fn = args.at(-1) as (m: EntityManager) => Promise<unknown>;
    const front = args.slice(0, -1);
    for (let tried = 0; ; tried++) {
      const s = { outside: false };
      try {
        return await scope.run(s, () => plain(...front, fn));
      } catch (e) {
        if (!isRetryable(e)) throw e;
        if (s.outside || tried >= MORE_TRIES) throw tryAgain();
        await pause();
      }
    }
  };
  return db;
}
