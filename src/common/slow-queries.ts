/**
 * Writes down every question to the database that takes longer than SLOW_QUERY_MS (500 when empty, 0 = off), and which page asked it:
 *   Slow: 1240 ms, GET /api/v1/shipments. SELECT ...
 * Never the values: they are names, phone numbers and codes. The same goes for an address with a key in it.
 */
import { Logger as NestLogger } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'typeorm';

const page = new AsyncLocalStorage<string>();
/** Our own words have no numbers in them and are short; everything else is an id, a key or a name. */
const plain = (path: string) => path.split('/').map((p) => (/^(v1|[a-z-]{1,30})?$/.test(p) ? p : ':id')).join('/');

export const whichPage = (req: Request, _res: Response, next: NextFunction) => page.run(`${req.method} ${plain(req.originalUrl.split('?')[0])}`, next);

export const slowAfter = (value: unknown) => (value === undefined || value === '' ? 500 : Number(value) || 0);

export class SlowQueries implements Logger {
  private readonly out = new NestLogger('SlowQueries');

  logQuerySlow(ms: number, query: string) {
    // Values written into the text itself go too.
    const text = query.replace(/'(?:[^']|'')*'/g, "'…'").replace(/\s+/g, ' ').trim();
    this.out.warn(`Slow: ${Math.round(ms)} ms, ${page.getStore() ?? 'background work'}. ${text.slice(0, 700)}`);
  }
  logQuery() {}
  logQueryError() {}
  logSchemaBuild() {}
  logMigration() {}
  log(level: 'log' | 'info' | 'warn', message: unknown) {
    if (level === 'warn') this.out.warn(message);
  }
}
