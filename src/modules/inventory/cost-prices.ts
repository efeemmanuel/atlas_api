/**
 * What one unit of a product cost the business: a moving average over all stock, worked out whenever goods come in at a known cost.
 * Call these after the stock itself was written, in the same transaction. Goods that come in without a cost leave it as it was.
 */
import { EntityManager } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Product } from '../products/entities/product.entity';

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

async function change(m: EntityManager, tenantId: string, productId: string, next: (now: number | null, onHand: number) => number | null) {
  const p = await m.findOneOrFail(Product, { where: { id: productId, tenantId }, lock: { mode: 'pessimistic_write' } });
  const [{ n }] = await m.query('SELECT coalesce(sum(on_hand), 0)::float8 AS n FROM stock_balances WHERE tenant_id = $1 AND product_id = $2', [tenantId, productId]);
  const cost = next(p.costPrice, n);
  if (cost !== p.costPrice) await m.update(Product, { id: productId, tenantId }, { costPrice: cost });
}

export const cameInAt = (m: EntityManager, tenantId: string, productId: string, quantity: number, unitCost: number) =>
  change(m, tenantId, productId, (now, onHand) => {
    const before = onHand - quantity;
    return round4(now === null || before <= 0 ? unitCost : (before * now + quantity * unitCost) / onHand);
  });

/** Takes a voided receipt back out of the average. When nothing sensible is left, the last known cost stays. */
export const tookBackAt = (m: EntityManager, tenantId: string, productId: string, quantity: number, unitCost: number) =>
  change(m, tenantId, productId, (now, onHand) => {
    if (now === null || onHand <= 0) return now;
    const cost = round4(((onHand + quantity) * now - quantity * unitCost) / onHand);
    return cost > 0 ? cost : now;
  });

/** What one unit of something made cost, from what went into it. Null when the cost of a material isn't known. */
export async function costOfMaking(m: EntityManager, tenantId: string, materials: { productId: string; used: number }[], quantity: number): Promise<number | null> {
  if (!materials.length) return null;
  const rows: { id: string; cost: number | null }[] = await m.query('SELECT id, cost_price::float8 AS cost FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenantId, materials.map((x) => x.productId)]);
  let sum = 0;
  for (const x of materials) {
    const cost = rows.find((r) => r.id === x.productId)?.cost ?? null;
    if (cost === null && x.used > 0) return null;
    sum += x.used * (cost ?? 0);
  }
  return round4(sum / quantity);
}

/** One line per product, at the average cost of its lines. Always in the same order, so two receipts can't block each other. */
export function byProduct(lines: { productId: string; quantity: number; unitCost?: number | null }[]) {
  const sums = new Map<string, { quantity: number; value: number; all: number }>();
  for (const l of lines) {
    const x = sums.get(l.productId) ?? { quantity: 0, value: 0, all: 0 };
    x.all += l.quantity;
    if (l.unitCost != null) Object.assign(x, { quantity: x.quantity + l.quantity, value: x.value + l.quantity * l.unitCost });
    sums.set(l.productId, x);
  }
  return [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([productId, x]) => ({ productId, quantity: x.all, unitCost: x.quantity ? x.value / x.quantity : null }));
}

/** Who may not see costs can't set them either. */
export function leaveOutCosts(user: AuthUser, lines: { unitCost?: number }[] = []) {
  if (user.hidden?.includes('costs')) for (const l of lines) delete l.unitCost;
}
