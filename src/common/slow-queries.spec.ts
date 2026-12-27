import { Logger } from '@nestjs/common';
import { SlowQueries, slowAfter, whichPage } from './slow-queries';

describe('Slow questions in the log', () => {
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const said = (method: string, originalUrl: string, sql: string) => {
    whichPage({ method, originalUrl } as any, {} as any, () => new SlowQueries().logQuerySlow(1240.4, sql));
    return warn.mock.calls.pop()![0] as string;
  };

  it('says how long, which page and what was asked, without anybody’s details', () => {
    expect(said('GET', '/api/v1/shipments?search=Ngozi', `SELECT *\n   FROM shipments WHERE receiver_name = 'Ngozi O''Brien'  AND tenant_id = $1`)).toBe(`Slow: 1240 ms, GET /api/v1/shipments. SELECT * FROM shipments WHERE receiver_name = '…' AND tenant_id = $1`);
    expect(said('POST', '/api/v1/delivery-links/abcdefghijklmnopqrstuvwxyzabcdef.0b1c/receive', 'SELECT 1')).toContain('POST /api/v1/delivery-links/:id/receive.');
    expect(said('GET', '/api/v1/rider-page/abcdefghijklmnopqrstuvwxyzabcdefgh', 'SELECT 1')).toContain('/rider-page/:id.');
    new SlowQueries().logQuerySlow(600, 'SELECT 1');
    expect(warn.mock.calls.pop()![0]).toContain('background work');
  });
  it('500 ms unless somebody chose', () => expect([undefined, '', '0', '200'].map(slowAfter)).toEqual([500, 500, 0, 200]));
});
