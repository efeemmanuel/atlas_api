/**
 * MatchingService: everything that came in must be somewhere. For each product and batch: what came in, and where all of it is now
 * (see matching.sql.ts for the sum). Nothing is stored: every answer is worked out from the records, so it can't fall behind them.
 */
import { BadRequestException, Injectable, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { FileFormatParam } from '../../common/bulk/bulk-routes';
import { writeCsv, writeXlsx } from '../../common/bulk/spreadsheet';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { InventoryErrors } from '../inventory/inventory.errors';
import { ProductsService } from '../products/products.service';
import { SettingsService } from '../settings/settings.service';
import { ListMatchingQuery, MatchingRecordsQuery, MatchingScope } from './matching.dto';
import { FLOW, HAPPENED, RECORDS, Stage, sums } from './matching.sql';

const MAX_ROWS = 50_000;
const PARTS = ['start', 'opening', 'made', 'bought', 'found', 'arrived', 'total', 'warehouses', 'road', 'delivered', 'used', 'damaged', 'missing', 'sent', 'unexplained'] as const;
export type Sum = Record<(typeof PARTS)[number], number>;
const FIELDS = PARTS.map((p) => `r.${p}::float8 AS ${p}`).join(', ');
const NOTHING = Object.fromEntries(PARTS.map((p) => [p, 0])) as Sum;

const SHOWS = { short: 'r.missing > 0', damaged: 'r.damaged > 0', road: 'r.road > 0', matched: 'r.missing <= 0 AND r.unexplained = 0', unexplained: 'r.unexplained <> 0' };
const RATE = 'r.missing / nullif(r.total, 0)';
const ORDER = { missing: 'r.missing DESC', rate: `${RATE} DESC NULLS LAST`, total: 'r.total DESC', name: 'p.name' };

@Injectable()
export class MatchingService {
  private readonly pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  constructor(
    private readonly db: DataSource,
    private readonly access: AccessService,
    private readonly products: ProductsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /** Products, or the batches of one product. */
  async list(user: AuthUser, q: ListMatchingQuery, by: 'product' | 'batch' = 'product') {
    const params = await this.params(user, q);
    const add = (v: unknown) => `$${params.push(v)}`;
    let where = 'true';
    if (q.q) {
      const text = add(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += by === 'batch' ? ` AND b.batch_number ILIKE ${text}` : ` AND (p.name ILIKE ${text} OR p.sku ILIKE ${text})`;
    }
    if (q.show) where += ` AND ${SHOWS[q.show]}`;
    const from = by === 'batch' ? 'JOIN batches b ON b.id = r.key JOIN products p ON p.id = b.product_id' : 'JOIN products p ON p.id = r.key';
    const rows: any[] = await this.db.query(
      `WITH ${sums(`${by}_id`)} SELECT p.id AS "productId", p.name, p.sku, p.unit_code AS "unitCode", ${by === 'batch' ? 'b.id AS "batchId", b.batch_number AS "batchNumber", b.expires_at::text AS "expiresAt", b.status::text AS "batchStatus",' : ''}
              ${FIELDS}, count(*) OVER ()::int AS n
         FROM rows r ${from} WHERE ${where} ORDER BY ${ORDER[q.sort]}, p.name, r.key LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`, params);
    return { data: rows.map(({ n: _n, ...r }) => ({ ...r, rate: rate(r) })), total: rows[0]?.n ?? 0, page: q.page, limit: q.limit };
  }

  /** The whole sum for what is looked at, how many products match, and where goods went missing or got damaged. */
  async summary(user: AuthUser, q: MatchingScope) {
    const params = await this.params(user, q);
    const zone = (await this.settings.getOrganisation(user.tenantId)).timezone;
    const [product, batch, [all], split] = await Promise.all([
      q.productId ? this.products.get(user.tenantId, q.productId) : null,
      q.batchId ? this.batch(user.tenantId, q.batchId) : null,
      this.db.query(
        `WITH ${sums('product_id')} SELECT count(*)::int AS products, ${Object.entries(SHOWS).map(([k, w]) => `count(*) FILTER (WHERE ${w})::int AS "n_${k}"`).join(', ')}, ${PARTS.map((p) => `coalesce(sum(r.${p}), 0)::float8 AS ${p}`).join(', ')}
           FROM rows r JOIN products p ON p.id = r.key`, params),
      this.db.query(
        `WITH ${HAPPENED} SELECT h.kind, h.stage, h.location_id AS "locationId", l.name AS location, h.month, sum(h.quantity)::float8 AS quantity, count(*)::int AS times
           FROM (SELECT *, to_char(at AT TIME ZONE $7, 'YYYY-MM') AS month FROM happened WHERE kind IN ('missing', 'damaged')) h LEFT JOIN locations l ON l.id = h.location_id
          GROUP BY GROUPING SETS ((h.kind, h.stage), (h.kind, h.location_id, l.name), (h.kind, h.month)) ORDER BY quantity DESC`, [...params, zone]),
    ]);
    const sum = { ...NOTHING, ...Object.fromEntries(PARTS.map((p) => [p, all[p]])) } as Sum;
    const grouped = (key: 'stage' | 'locationId' | 'month') => (split as any[]).filter((x) => x[key] !== null) as (Split & { stage: Stage; locationId: string; location: string; month: string })[];
    return {
      product: product && { id: product.id, name: product.name, sku: product.sku, unitCode: product.unitCode },
      batch,
      sum: { ...sum, rate: rate(sum) },
      products: all.products as number,
      counts: Object.fromEntries(Object.keys(SHOWS).map((k) => [k, all[`n_${k}`]])) as Record<keyof typeof SHOWS, number>,
      stages: grouped('stage').map(({ kind, stage, quantity, times }) => ({ kind, stage, quantity, times })),
      places: places(grouped('locationId')),
      months: months(grouped('month')),
    };
  }

  /** The records behind one part of the sum, newest first. */
  async records(user: AuthUser, q: MatchingRecordsQuery) {
    const params = await this.params(user, q);
    const add = (v: unknown) => `$${params.push(v)}`;
    const page = `LIMIT ${add(q.limit)} OFFSET ${add((q.page - 1) * q.limit)}`;
    const names = `p.id AS "productId", p.name AS product, p.unit_code AS "unitCode", x.batch_id AS "batchId", b.batch_number AS "batchNumber", l.name AS location`;
    const joins = `JOIN products p ON p.id = x.product_id LEFT JOIN batches b ON b.id = x.batch_id LEFT JOIN locations l ON l.id = x.location_id`;
    if (q.kind === 'warehouses') {
      const rows: any[] = await this.db.query(
        `WITH ${FLOW}, stood AS (
           SELECT product_id, batch_id, location_id, sum(quantity) AS quantity FROM (
             SELECT product_id, batch_id, location_id, quantity FROM balance
             UNION ALL SELECT product_id, batch_id, location_id, -quantity FROM ledger WHERE occurred_at >= coalesce($6::timestamptz, 'infinity')) s
           GROUP BY 1, 2, 3 HAVING sum(quantity) <> 0)
         SELECT ${names}, x.quantity::float8 AS quantity, 'warehouses' AS kind, NULL AS stage, count(*) OVER ()::int AS n FROM stood x ${joins} WHERE $5::timestamptz IS NULL OR true /* every parameter must be used */ ORDER BY x.quantity DESC, l.name ${page}`, params);
      return paged(rows, q);
    }
    const seesDrivers = (await this.access.getAccess(user.tenantId, user.userId)).has('drivers.view');
    const rows: any[] = await this.db.query(
      `WITH ${RECORDS}, x AS (SELECT *, count(*) OVER ()::int AS n FROM records WHERE kind = ${add(q.kind)} AND (${add(q.stage ?? null)}::text IS NULL OR stage = $${params.length}::text) ORDER BY at DESC NULLS LAST, doc_id, batch_id ${page})
       SELECT ${names}, x.kind, x.stage, x.quantity::float8 AS quantity, x.at, nullif(x.reason, '') AS reason, x.doc_type AS "docType", x.doc_id AS "docId", coalesce(s.number, t.number, a.number, g.number, pr.number) AS "docNumber",
              u.full_name AS by, ${seesDrivers ? 'd.full_name' : 'NULL'} AS driver, x.n
         FROM x ${joins}
         LEFT JOIN shipments s ON x.doc_type = 'shipment' AND s.id = x.doc_id LEFT JOIN transfers t ON x.doc_type = 'transfer' AND t.id = x.doc_id
         LEFT JOIN stock_adjustments a ON x.doc_type = 'stock_adjustment' AND a.id = x.doc_id LEFT JOIN goods_receipts g ON x.doc_type = 'goods_receipt' AND g.id = x.doc_id
         LEFT JOIN production_receipts pr ON x.doc_type = 'production_receipt' AND pr.id = x.doc_id
         LEFT JOIN users u ON u.id = coalesce(x.by_id, CASE x.doc_type WHEN 'transfer' THEN t.dispatched_by END) AND u.tenant_id = $1 LEFT JOIN drivers d ON d.id = x.driver_id
        ORDER BY x.at DESC NULLS LAST, x.doc_id, x.batch_id`, params);
    return paged(rows, q);
  }

  async file(user: AuthUser, format: FileFormatParam, { format: _f, ...filters }: Record<string, unknown>) {
    await this.access.requireScope(user, 'chain.export');
    const q = Object.assign(await this.pipe.transform(filters, { type: 'query', metatype: ListMatchingQuery }), { page: 1, limit: MAX_ROWS });
    const { data, total } = await this.list(user, q, q.productId ? 'batch' : 'product');
    if (total > MAX_ROWS) throw new BadRequestException({ code: 'EXPORT_TOO_BIG', message: 'That is too much for one file. Use the filters to take fewer.' });
    const numbers: [string, keyof Sum][] = [
      ['At the start', 'start'], ['First stock', 'opening'], ['Made', 'made'], ['Bought', 'bought'], ['Found', 'found'], ['From other warehouses', 'arrived'], ['Total to account for', 'total'],
      ['In warehouses', 'warehouses'], ['On the road', 'road'], ['Delivered', 'delivered'], ['Used in production', 'used'], ['Damaged or written off', 'damaged'], ['Missing', 'missing'], ['To other warehouses', 'sent'], ['Not explained', 'unexplained'],
    ];
    const rows = data.map((r) => ({ SKU: r.sku, Product: r.name, ...(q.productId && { Batch: r.batchNumber }), Unit: r.unitCode, ...Object.fromEntries(numbers.map(([h, k]) => [h, String(r[k])])), 'Missing %': String(r.rate) }));
    const headings = ['SKU', 'Product', ...(q.productId ? ['Batch'] : []), 'Unit', ...numbers.map(([h]) => h), 'Missing %'];
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'export.downloaded', entityType: 'export', details: { name: 'Goods matching', rows: rows.length, format, ...(Object.keys(filters).length && { filters }) } });
    const name = `goods-matching-${new Date().toISOString().slice(0, 10)}.${format}`;
    return format === FileFormatParam.CSV
      ? { buffer: writeCsv(headings, rows), type: 'text/csv; charset=utf-8', name }
      : { buffer: await writeXlsx(headings, rows, 'Goods matching', [...numbers.map(([h]) => h), 'Missing %']), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name };
  }

  private async batch(tenantId: string, id: string) {
    const [b] = await this.db.query(`SELECT b.id, b.batch_number AS "batchNumber", b.product_id AS "productId", p.name AS product, p.unit_code AS "unitCode", b.manufactured_at::text AS "manufacturedAt", b.expires_at::text AS "expiresAt", b.status::text AS status, b.recall_reason AS "recallReason"
      FROM batches b JOIN products p ON p.id = b.product_id WHERE b.tenant_id = $1 AND b.id = $2`, [tenantId, id]);
    if (!b) throw InventoryErrors.batchNotFound();
    return b as { id: string; batchNumber: string; productId: string; product: string; unitCode: string; manufacturedAt: string | null; expiresAt: string | null; status: string; recallReason: string | null };
  }

  /** $1 to $6 of the query: only warehouses in branches this person may see, and the days turned into moments of the business's own clock. */
  private async params(user: AuthUser, q: MatchingScope): Promise<unknown[]> {
    if (q.from && q.to && q.from > q.to) throw new BadRequestException({ code: 'PERIOD_INVALID', message: 'The first day must be before the last one.' });
    const scope: BranchScope = await this.access.requireScope(user, 'chain.view');
    let places: string[] | null = null;
    if (scope !== 'all' || q.branchId || q.locationId) {
      const rows: { id: string }[] = await this.db.query(
        'SELECT id FROM locations WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR branch_id = $3::uuid) AND ($4::uuid IS NULL OR id = $4::uuid)',
        [user.tenantId, scope === 'all' ? null : scope, q.branchId ?? null, q.locationId ?? null]);
      places = rows.map((r) => r.id);
    }
    let from: Date | null = null, to: Date | null = null;
    if (q.from || q.to) {
      const zone = (await this.settings.getOrganisation(user.tenantId)).timezone;
      [{ from, to }] = await this.db.query('SELECT $1::date::timestamp AT TIME ZONE $3 AS from, ($2::date + 1)::timestamp AT TIME ZONE $3 AS to', [q.from ?? null, q.to ?? null, zone]);
    }
    return [user.tenantId, places, q.productId ?? null, q.batchId ?? null, from, to];
  }
}

/** Missing out of everything to account for, in percent. */
const rate = (r: Pick<Sum, 'missing' | 'total'>) => (r.total > 0 ? Math.round((r.missing / r.total) * 10_000) / 100 : 0);
const paged = (rows: any[], q: { page: number; limit: number }) => ({ data: rows.map(({ n: _n, ...r }) => r), total: (rows[0]?.n ?? 0) as number, page: q.page, limit: q.limit });

type Split = { kind: 'missing' | 'damaged'; quantity: number; times: number };
function places(rows: (Split & { locationId: string; location: string })[]) {
  const all = new Map<string, { id: string; name: string; missing: number; damaged: number }>();
  for (const r of rows) {
    const p = all.get(r.locationId) ?? { id: r.locationId, name: r.location, missing: 0, damaged: 0 };
    p[r.kind] = r.quantity;
    all.set(r.locationId, p);
  }
  return [...all.values()].sort((a, b) => b.missing - a.missing || b.damaged - a.damaged).slice(0, 10);
}
/** Every month from the first with a loss to the last, the quiet ones too, the latest twelve. */
function months(rows: (Split & { month: string })[]) {
  if (!rows.length) return [];
  const keys = rows.map((r) => r.month).sort();
  const out: { month: string; missing: number; damaged: number }[] = [];
  for (let m = keys[0]; m <= keys[keys.length - 1]; ) {
    const of = (kind: string) => rows.find((r) => r.month === m && r.kind === kind)?.quantity ?? 0;
    out.push({ month: m, missing: of('missing'), damaged: of('damaged') });
    const [y, n] = m.split('-').map(Number);
    m = n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`;
  }
  return out.slice(-12);
}
