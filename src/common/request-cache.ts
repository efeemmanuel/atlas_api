/**
 * Remembers an answer for the rest of one request. The same rights and settings are asked for several times while a page is made
 * (guards, scope, private details); the database is asked once. Nothing is kept from one request to the next, so a role taken away or a
 * feature switched off counts on the very next click, on every server.
 *
 * Only requests that read (GET) remember: one that changes something always asks again. Outside a request nothing is remembered.
 */
import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';

const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function requestCache(req: Request, _res: Response, next: NextFunction) {
  if (req.method === 'GET') store.run(new Map(), next);
  else next();
}

/** Whoever gets the answer shares it with others: read it, don't change it. */
export function oncePerRequest<T>(key: string, ask: () => Promise<T>): Promise<T> {
  const known = store.getStore();
  if (!known) return ask();
  let answer = known.get(key) as Promise<T> | undefined;
  if (!answer) {
    answer = ask();
    known.set(key, answer);
  }
  return answer;
}
