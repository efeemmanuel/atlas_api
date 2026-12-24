import { oncePerRequest, requestCache } from './request-cache';

describe('Remembering within one request', () => {
  let asked = 0;
  const ask = () => oncePerRequest('rights:musa', async () => ++asked);
  const request = (method: string) => new Promise<number[]>((done) => requestCache({ method } as any, {} as any, () => void Promise.all([ask(), ask()]).then(done)));
  beforeEach(() => (asked = 0));

  it('asks once while a page is read, and again for the next one', async () => {
    expect(await request('GET')).toEqual([1, 1]);
    expect(await request('GET')).toEqual([2, 2]);
  });

  it('always asks when something changes, and outside a request', async () => {
    expect(await request('POST')).toEqual([1, 2]);
    expect([await ask(), await ask()]).toEqual([3, 4]);
  });
});
