/**
 * DiscountsService: fixed prices. An order with a line below the product's price (or with a product that has no price) can't be confirmed until
 * somebody else approves it, where the business needs a second person for it (access/approvals.ts). Whoever typed the prices, or wrote the order, never approves it; an owner may, since nobody stands above them.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { needsSecond } from '../access/approvals';
import { holdersOf, ownersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { Product } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { Order, OrderLine, OrderStatus } from './order.entity';
import { OrderErrors } from './orders.errors';

const round2 = (n: number) => Math.round(n * 100) / 100;

type Priced = Pick<OrderLine, 'productId' | 'quantity' | 'unitPrice'>;
const signature = (lines: Priced[]) => lines.map((l) => `${l.productId}|${l.quantity}|${l.unitPrice}`).sort().join();

@Injectable()
export class DiscountsService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly access: AccessService,
    private readonly notices: NoticesService,
    private readonly audit: AuditService,
  ) {}

  /** What each product sells for now. */
  async prices(m: EntityManager, tenantId: string, lines: Priced[]): Promise<Map<string, number | null>> {
    const rows = await m.find(Product, { where: { tenantId, id: In(lines.map((l) => l.productId)) }, select: { id: true, price: true } });
    return new Map(rows.map((r) => [r.id, r.price]));
  }

  private below(l: Priced, prices: Map<string, number | null>) {
    const price = prices.get(l.productId) ?? null;
    return price === null || l.unitPrice < price;
  }

  /** Lines were saved: note each product's price, and whether this now needs approval. The same lines keep the decision they had. */
  async priced(m: EntityManager, user: AuthUser, order: Order, rows: OrderLine[], before: Priced[]): Promise<void> {
    const prices = await this.prices(m, order.tenantId, rows);
    for (const r of rows) r.listPrice = prices.get(r.productId) ?? null;
    const needs = (await this.settings.getOperational(order.tenantId)).fixedPrices && rows.some((r) => this.below(r, prices));
    if (needs && order.discountStatus !== 'none' && signature(rows) === signature(before)) return;
    const own = needs && !(await needsSecond(m, order.tenantId, user.userId, 'important'));
    Object.assign(order, { discountStatus: !needs ? 'none' : own ? 'approved' : 'waiting', pricedBy: user.userId, discountBy: own ? user.userId : null, discountAt: own ? new Date() : null, discountNote: null });
  }

  /** Before confirming, against today's prices. True: it still waits for approval. */
  async stops(m: EntityManager, user: AuthUser, order: Order, lines: OrderLine[]): Promise<boolean> {
    if (order.discountStatus === 'approved' || !(await this.settings.getOperational(order.tenantId)).fixedPrices) return false;
    const prices = await this.prices(m, order.tenantId, lines);
    if (lines.some((l) => this.below(l, prices))) {
      if (order.discountStatus === 'refused' || (await needsSecond(m, order.tenantId, user.userId, 'important'))) return true;
      Object.assign(order, { discountStatus: 'approved', discountBy: user.userId, discountAt: new Date() });
      return false;
    }
    if (order.discountStatus !== 'none') order.discountStatus = 'none'; // the price came down meanwhile
    return false;
  }

  /** Marks it as waiting (a price or the rule may have changed since it was saved) and tells whoever may decide. */
  async ask(order: Order): Promise<void> {
    await this.db.getRepository(Order).update({ id: order.id, discountStatus: 'none' }, { discountStatus: 'waiting' });
    const people = await holdersOf(this.db, order.tenantId, 'orders.discount', order.branchId);
    const may = people.map((p) => p.id).filter((id) => id !== order.pricedBy && id !== order.createdBy);
    await this.notices.tell(order.tenantId, may.length ? may : people.map((p) => p.id), { title: `${order.number} sells below the price`, detail: 'It waits for somebody to approve or refuse the discount.', href: `/orders/${order.id}`, email: true });
  }

  /** For the order's page: what is below the price, who decided, and whether this person may. */
  async about(user: AuthUser, order: Order & { lines: OrderLine[] }) {
    if (order.discountStatus === 'none') return null;
    const off = order.lines.filter((l) => l.listPrice === null || l.unitPrice < l.listPrice);
    const names = new Map((await this.db.query('SELECT id, full_name AS name FROM users WHERE id = ANY($1::uuid[]) UNION SELECT id, full_name FROM platform_admins WHERE id = ANY($1::uuid[])', [[order.discountBy, order.pricedBy].filter(Boolean)])).map((r: { id: string; name: string }) => [r.id, r.name]));
    return {
      status: order.discountStatus, by: names.get(order.discountBy) ?? null, at: order.discountAt, note: order.discountNote, pricedBy: names.get(order.pricedBy) ?? null,
      discountAmount: round2(off.reduce((t, l) => t + (l.listPrice === null ? 0 : (l.listPrice - l.unitPrice) * l.quantity), 0)), unpriced: off.filter((l) => l.listPrice === null).length,
      canDecide: order.status === OrderStatus.DRAFT && order.discountStatus === 'waiting' && (await this.may(user, order)),
    };
  }

  private async may(user: AuthUser, order: Order): Promise<boolean> {
    const scope = (await this.access.getAccess(user.tenantId, user.userId)).get('orders.discount');
    if (!scope || (scope !== 'all' && !scope.includes(order.branchId))) return false;
    if (user.userId !== order.pricedBy && user.userId !== order.createdBy) return true;
    return (await ownersOf(this.db, user.tenantId)).includes(user.userId) || !(await needsSecond(this.db, user.tenantId, user.userId, 'important'));
  }

  async decide(user: AuthUser, id: string, approve: boolean, note: string | null, scope: BranchScope): Promise<void> {
    const order = await this.db.transaction(async (m) => {
      const o = await m.findOne(Order, { where: { id, tenantId: user.tenantId }, lock: { mode: 'pessimistic_write' } });
      if (!o || (scope !== 'all' && !scope.includes(o.branchId))) throw OrderErrors.notFound();
      if (o.status !== OrderStatus.DRAFT || o.discountStatus !== 'waiting') throw OrderErrors.noDiscountWaiting(o.number);
      if (!(await this.may(user, o))) throw OrderErrors.ownDiscount();
      await m.update(Order, { id }, { discountStatus: approve ? 'approved' : 'refused', discountBy: user.userId, discountAt: new Date(), discountNote: note });
      return o;
    });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: approve ? 'order.discount_approved' : 'order.discount_refused', entityType: 'order', entityId: id, details: { number: order.number, ...(note && { note }) } });
    await this.notices.tell(user.tenantId, [order.pricedBy, order.createdBy].filter((x) => x !== user.userId), { title: `The discount on ${order.number} was ${approve ? 'approved' : 'refused'}`, detail: note ?? (approve ? 'The order can be confirmed now.' : 'Change the prices to go on.'), href: `/orders/${id}` });
  }
}
