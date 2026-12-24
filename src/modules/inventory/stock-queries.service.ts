/**
 * Read-only stock views: balances, totals, the ledger, batch suggestions (first expiry first out),
 * batch lists, batch trace, and the ledger check.
 *
 * Plain SQL is used where rows from several tables are joined and summed; it is easier to read
 * than the equivalent query builder chain. Every query filters by tenant and, where given, branch scope.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, DataSource, FindOptionsWhere, In, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { LocationsService } from '../locations/locations.service';
import { ProductsService } from '../products/products.service';
import { BatchesQuery, MovementsQuery, StockQuery, SuggestBatchQuery } from './dto/inventory.dto';
import { Batch, BatchStatus, StockMovement } from './entities/stock.entity';
import { InventoryErrors } from './inventory.errors';
import { round3, today } from './stock.service';

/** Builds "$n" placeholders as values are added, so the SQL stays readable and safe. */
class Params {
  values: unknown[] = [];
  add(v: unknown) {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

/** " AND <col> = ANY($n)" for a limited scope, nothing for 'all'. */
function scopeSql(p: Params, column: string, scope: BranchScope) {
  return scope === 'all' ? '' : ` AND ${column} = ANY(${p.add(scope)}::uuid[])`;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Fixed ORDER BY strings, picked by name (never user text). */
const STOCK_ORDER = {
  product: 's.product_name, s.location_name, s.expires_at NULLS LAST, s.batch_number',
  available_asc: 's.available ASC, s.product_name',
  available_desc: 's.available DESC, s.product_name',
  expiry: 's.expires_at ASC NULLS LAST, s.product_name',
} as const;

@Injectable()
export class StockQueriesService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(StockMovement) private readonly movements: Repository<StockMovement>,
    @InjectRepository(Batch) private readonly batches: Repository<Batch>,
    private readonly locations: LocationsService,
    private readonly products: ProductsService,
  ) {}

  /** Balance rows (per batch) with the location total, so low stock can be shown per location. */
  async stock(tenantId: string, q: StockQuery, scope: BranchScope = 'all') {
    const p = new Params();
    let where = `b.tenant_id = ${p.add(tenantId)}` + scopeSql(p, 'b.branch_id', scope);
    if (q.locationId) where += ` AND b.location_id = ${p.add(q.locationId)}`;
    if (q.productId) where += ` AND b.product_id = ${p.add(q.productId)}`;
    if (q.batchId) where += ` AND b.batch_id = ${p.add(q.batchId)}`;
    if (q.q) where += ` AND (pr.name ILIKE ${p.add(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)} OR pr.sku ILIKE ${p.add(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)})`;
    if (q.flag === 'expired') where += ` AND bt.expires_at < ${p.add(today())}::date`;
    if (q.flag === 'expiring') where += ` AND bt.expires_at >= ${p.add(today())}::date AND bt.expires_at < ${p.add(today())}::date + 30`;
    if (q.flag === 'recalled') where += ` AND bt.status = ${p.add(BatchStatus.RECALLED)}`;

    const inner = `
      SELECT b.id, b.product_id, pr.sku, pr.name AS product_name, pr.unit_code, pr.reorder_level,
             b.location_id, l.code AS location_code, l.name AS location_name,
             b.batch_id, bt.batch_number, bt.expires_at::text AS expires_at, bt.status AS batch_status,
             b.on_hand, b.reserved, b.on_hand - b.reserved AS available,
             SUM(b.on_hand) OVER (PARTITION BY b.product_id, b.location_id) AS location_total
      FROM stock_balances b
      JOIN products pr ON pr.id = b.product_id
      JOIN locations l ON l.id = b.location_id
      LEFT JOIN batches bt ON bt.id = b.batch_id
      WHERE ${where}`;
    let outer = 'WHERE 1=1';
    if (!q.includeEmpty) outer += ' AND (s.on_hand <> 0 OR s.reserved <> 0)';
    if (q.lowStock) outer += ' AND s.reorder_level IS NOT NULL AND s.location_total <= s.reorder_level';

    const rows: any[] = await this.dataSource.query(
      `SELECT s.*, COUNT(*) OVER () AS total_rows FROM (${inner}) s ${outer}
       ORDER BY ${STOCK_ORDER[q.sort ?? 'product']}
       LIMIT ${p.add(q.limit)} OFFSET ${p.add((q.page - 1) * q.limit)}`,
      p.values,
    );
    const day = today();
    return {
      data: rows.map((r) => ({
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        unitCode: r.unit_code,
        locationId: r.location_id,
        locationCode: r.location_code,
        locationName: r.location_name,
        batchId: r.batch_id,
        batchNumber: r.batch_number,
        expiresAt: r.expires_at,
        expired: !!r.expires_at && r.expires_at < day,
        recalled: r.batch_status === BatchStatus.RECALLED,
        onHand: num(r.on_hand),
        reserved: num(r.reserved),
        available: num(r.available),
        locationTotal: num(r.location_total),
        reorderLevel: num(r.reorder_level),
        lowStock: r.reorder_level !== null && Number(r.location_total) <= Number(r.reorder_level),
      })),
      total: rows.length ? Number(rows[0].total_rows) : 0,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Counts for the stock cards and chips, within your branches. */
  async overview(tenantId: string, locationId: string | undefined, scope: BranchScope = 'all') {
    const p = new Params();
    let where = `b.tenant_id = ${p.add(tenantId)}` + scopeSql(p, 'b.branch_id', scope);
    if (locationId) where += ` AND b.location_id = ${p.add(locationId)}`;
    const day = p.add(today());
    const [r] = await this.dataSource.query(
      `WITH t AS (
         SELECT b.product_id, b.location_id, SUM(b.on_hand) AS on_hand, MAX(pr.reorder_level) AS reorder_level
         FROM stock_balances b JOIN products pr ON pr.id = b.product_id WHERE ${where} GROUP BY b.product_id, b.location_id)
       SELECT
         (SELECT COUNT(DISTINCT product_id) FROM t WHERE on_hand > 0) AS products,
         (SELECT COALESCE(SUM(on_hand), 0) FROM t) AS units,
         (SELECT COUNT(*) FROM t WHERE reorder_level IS NOT NULL AND on_hand <= reorder_level) AS low,
         (SELECT COUNT(*) FROM stock_balances b JOIN batches bt ON bt.id = b.batch_id WHERE ${where} AND b.on_hand > 0 AND bt.expires_at < ${day}::date) AS expired,
         (SELECT COUNT(*) FROM stock_balances b JOIN batches bt ON bt.id = b.batch_id WHERE ${where} AND b.on_hand > 0 AND bt.expires_at >= ${day}::date AND bt.expires_at < ${day}::date + 30) AS expiring,
         (SELECT COUNT(*) FROM stock_balances b JOIN batches bt ON bt.id = b.batch_id WHERE ${where} AND b.on_hand > 0 AND bt.status = ${p.add(BatchStatus.RECALLED)}) AS recalled`,
      p.values,
    );
    return { products: Number(r.products), units: Number(r.units), low: Number(r.low), expired: Number(r.expired), expiring: Number(r.expiring), recalled: Number(r.recalled) };
  }

  /** One product's totals per location (only locations in scope). */
  async summary(tenantId: string, productId: string, scope: BranchScope = 'all') {
    const product = await this.products.get(tenantId, productId);
    const p = new Params();
    const rows: any[] = await this.dataSource.query(
      `SELECT b.location_id, l.code, l.name, SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved
       FROM stock_balances b JOIN locations l ON l.id = b.location_id
       WHERE b.tenant_id = ${p.add(tenantId)} AND b.product_id = ${p.add(productId)}${scopeSql(p, 'b.branch_id', scope)}
       GROUP BY b.location_id, l.code, l.name ORDER BY l.name`,
      p.values,
    );
    const locations = rows.map((r) => ({
      locationId: r.location_id,
      locationCode: r.code,
      locationName: r.name,
      onHand: num(r.on_hand),
      reserved: num(r.reserved),
      available: round3(Number(r.on_hand) - Number(r.reserved)),
      lowStock: product.reorderLevel !== null && Number(r.on_hand) <= product.reorderLevel,
    }));
    const sum = (k: 'onHand' | 'reserved' | 'available') => round3(locations.reduce((t, l) => t + (l[k] ?? 0), 0));
    return { productId, sku: product.sku, name: product.name, unitCode: product.unitCode, reorderLevel: product.reorderLevel, onHand: sum('onHand'), reserved: sum('reserved'), available: sum('available'), locations };
  }

  /** The ledger, newest first. */
  async ledger(tenantId: string, q: MovementsQuery, scope: BranchScope = 'all') {
    const from = q.from ? new Date(`${q.from}T00:00:00Z`) : undefined;
    const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined;
    const where: FindOptionsWhere<StockMovement> = {
      tenantId,
      ...(scope !== 'all' && { branchId: In(scope) }),
      ...(q.productId && { productId: q.productId }),
      ...(q.locationId && { locationId: q.locationId }),
      ...(q.batchId && { batchId: q.batchId }),
      ...(q.type && { type: q.type }),
      ...(from && to ? { occurredAt: Between(from, to) } : from ? { occurredAt: MoreThanOrEqual(from) } : to ? { occurredAt: LessThanOrEqual(to) } : {}),
    };
    const [data, total] = await this.movements.findAndCount({
      where,
      order: { occurredAt: 'DESC', createdAt: 'DESC' },
      skip: (q.page - 1) * q.limit,
      take: q.limit,
    });
    return { data, total, page: q.page, limit: q.limit };
  }

  /**
   * First expiry first out: batches with stock at the location, earliest expiry first,
   * skipping expired and recalled ones, until the quantity is covered.
   */
  async suggestBatch(tenantId: string, q: SuggestBatchQuery, scope: BranchScope = 'all') {
    const location = await this.locations.get(tenantId, q.locationId, scope);
    const product = await this.products.get(tenantId, q.productId);
    const p = new Params();
    const rows: any[] = await this.dataSource.query(
      `SELECT b.batch_id, bt.batch_number, bt.expires_at::text AS expires_at, b.on_hand - b.reserved AS available
       FROM stock_balances b LEFT JOIN batches bt ON bt.id = b.batch_id
       WHERE b.tenant_id = ${p.add(tenantId)} AND b.product_id = ${p.add(product.id)} AND b.location_id = ${p.add(location.id)}
         AND b.on_hand - b.reserved > 0
         AND (b.batch_id IS NULL OR (bt.status = 'active' AND (bt.expires_at IS NULL OR bt.expires_at >= ${p.add(today())})))
       ORDER BY bt.expires_at NULLS LAST, bt.batch_number`,
      p.values,
    );
    let left = q.quantity;
    const suggestions = [];
    for (const r of rows) {
      if (left <= 0) break;
      const take = round3(Math.min(left, Number(r.available)));
      suggestions.push({ batchId: r.batch_id, batchNumber: r.batch_number, expiresAt: r.expires_at, available: Number(r.available), take });
      left = round3(left - take);
    }
    const totalAvailable = round3(rows.reduce((t, r) => t + Number(r.available), 0));
    return { productId: product.id, locationId: location.id, quantity: q.quantity, enough: left <= 0, totalAvailable, suggestions };
  }

  /** Batches with their on-hand total (in scope), earliest expiry first. */
  async listBatches(tenantId: string, q: BatchesQuery, scope: BranchScope = 'all') {
    const p = new Params();
    let where = `bt.tenant_id = ${p.add(tenantId)}`;
    if (q.productId) where += ` AND bt.product_id = ${p.add(q.productId)}`;
    if (q.expiringBefore) where += ` AND bt.expires_at <= ${p.add(q.expiringBefore)}`;
    const scopeJoin = scopeSql(p, 'b.branch_id', scope);
    const rows: any[] = await this.dataSource.query(
      `SELECT bt.id, bt.product_id, bt.batch_number, bt.manufactured_at::text AS manufactured_at, bt.expires_at::text AS expires_at, bt.status, pr.sku, pr.name AS product_name, pr.unit_code, COALESCE(SUM(b.on_hand), 0) AS on_hand, COUNT(*) OVER () AS total_rows
       FROM batches bt
       JOIN products pr ON pr.id = bt.product_id
       LEFT JOIN stock_balances b ON b.batch_id = bt.id AND b.tenant_id = bt.tenant_id${scopeJoin}
       WHERE ${where}
       GROUP BY bt.id, pr.sku, pr.name, pr.unit_code
       ORDER BY bt.expires_at NULLS LAST, bt.batch_number
       LIMIT ${p.add(q.limit)} OFFSET ${p.add((q.page - 1) * q.limit)}`,
      p.values,
    );
    const day = today();
    return {
      data: rows.map((r) => ({
        id: r.id,
        productId: r.product_id,
        sku: r.sku,
        productName: r.product_name,
        unitCode: r.unit_code,
        batchNumber: r.batch_number,
        manufacturedAt: r.manufactured_at,
        expiresAt: r.expires_at,
        status: r.status,
        expired: !!r.expires_at && r.expires_at < day,
        onHand: num(r.on_hand),
      })),
      total: rows.length ? Number(rows[0].total_rows) : 0,
      page: q.page,
      limit: q.limit,
    };
  }

  /** Every movement of a batch in time order. Steps outside the caller's branches show as "Another warehouse". */
  async trace(tenantId: string, batchId: string, scope: BranchScope = 'all') {
    const batch = await this.batches.findOne({ where: { id: batchId, tenantId } });
    if (!batch) throw InventoryErrors.batchNotFound();
    const product = await this.products.get(tenantId, batch.productId);
    const rows: any[] = await this.dataSource.query(
      `SELECT m.*, l.code AS location_code, l.name AS location_name
       FROM stock_movements m JOIN locations l ON l.id = m.location_id
       WHERE m.tenant_id = $1 AND m.batch_id = $2
       ORDER BY m.occurred_at, m.created_at`,
      [tenantId, batchId],
    );
    const visible = (branchId: string) => scope === 'all' || scope.includes(branchId);
    return {
      batch: { ...batch, expired: !!batch.expiresAt && batch.expiresAt < today() },
      product: { id: product.id, sku: product.sku, name: product.name, unitCode: product.unitCode },
      steps: rows.map((r) =>
        visible(r.branch_id)
          ? {
              occurredAt: r.occurred_at,
              type: r.type,
              quantity: Number(r.quantity),
              locationId: r.location_id,
              locationCode: r.location_code,
              locationName: r.location_name,
              sourceType: r.source_type,
              sourceId: r.source_id,
              reasonCode: r.reason_code,
            }
          : { occurredAt: r.occurred_at, type: r.type, quantity: Number(r.quantity), locationId: null, locationCode: null, locationName: 'Another warehouse', sourceType: null, sourceId: null, reasonCode: null },
      ),
    };
  }

  /** Compares each balance with the sum of its movements. Any row returned is a problem. */
  async verify(tenantId: string, locationId?: string) {
    const p = new Params();
    const t = p.add(tenantId);
    const loc = locationId ? ` AND location_id = ${p.add(locationId)}` : '';
    const rows: any[] = await this.dataSource.query(
      `WITH m AS (
         SELECT product_id, location_id, batch_id, SUM(quantity) AS total
         FROM stock_movements WHERE tenant_id = ${t}${loc}
         GROUP BY product_id, location_id, batch_id
       ), b AS (
         SELECT product_id, location_id, batch_id, on_hand, reserved FROM stock_balances WHERE tenant_id = ${t}${loc}
       )
       SELECT COALESCE(b.product_id, m.product_id) AS product_id, COALESCE(b.location_id, m.location_id) AS location_id,
              COALESCE(b.batch_id, m.batch_id) AS batch_id, b.on_hand, b.reserved, COALESCE(m.total, 0) AS ledger
       FROM b FULL JOIN m ON m.product_id = b.product_id AND m.location_id = b.location_id AND m.batch_id IS NOT DISTINCT FROM b.batch_id
       WHERE COALESCE(b.on_hand, 0) <> COALESCE(m.total, 0) OR b.on_hand < 0 OR b.reserved < 0 OR b.reserved > b.on_hand`,
      p.values,
    );
    const [{ count }] = await this.dataSource.query(`SELECT COUNT(*) AS count FROM stock_balances WHERE tenant_id = $1${locationId ? ' AND location_id = $2' : ''}`, locationId ? [tenantId, locationId] : [tenantId]);
    return {
      checkedBalances: Number(count),
      ok: rows.length === 0,
      problems: rows.map((r) => ({ productId: r.product_id, locationId: r.location_id, batchId: r.batch_id, onHand: num(r.on_hand), reserved: num(r.reserved), ledgerTotal: Number(r.ledger) })),
    };
  }
}
