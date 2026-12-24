/** Tells internal control and the owners about each sale, wherever it happens. The amount goes only to people who may see prices. */
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { holdersOf } from '../access/holders';
import { AlertsService } from '../alerts/alerts.service';
import { NoticesService } from '../notices/notices.service';

@Injectable()
export class SalesNoticesService {
  private readonly logger = new Logger(SalesNoticesService.name);

  constructor(private readonly db: DataSource, private readonly alerts: AlertsService, private readonly notices: NoticesService) {}

  /** The sale is already saved: whatever goes wrong here never undoes it. */
  async sold(user: AuthUser, orderId: string): Promise<void> {
    try {
      const t = user.tenantId;
      if (!(await this.alerts.isOn(t)) || !(await this.alerts.getRules(t)).newSale.enabled) return;
      const [o] = await this.db.query(
        `SELECT o.number, o.branch_id AS "branchId", b.name AS branch, c.name AS customer, u.full_name AS seller, o.currency, o.total::float8 AS total, count(l.id)::int AS lines
           FROM orders o JOIN branches b ON b.id = o.branch_id JOIN partners c ON c.id = o.customer_partner_id JOIN order_lines l ON l.order_id = o.id
           LEFT JOIN users u ON u.id = $3 AND u.tenant_id = o.tenant_id
          WHERE o.id = $1 AND o.tenant_id = $2 GROUP BY o.id, b.name, c.name, u.full_name`, [orderId, t, user.userId]);
      if (!o) return;
      const [hear, prices] = await Promise.all([holdersOf(this.db, t, 'orders.hear', o.branchId), holdersOf(this.db, t, 'private.prices', o.branchId)]);
      const see = new Set(prices.map((p) => p.id));
      const others = hear.map((p) => p.id).filter((id) => id !== user.userId);
      const cash = new Intl.NumberFormat('en-NG', { style: 'currency', currency: o.currency, maximumFractionDigits: 0 }).format(o.total);
      const said = (amount: string) => ({ title: `Sale in ${o.branch}: ${amount}${o.customer}`, detail: `${o.number}, ${o.lines} ${o.lines === 1 ? 'product' : 'products'}${o.seller ? `. Confirmed by ${o.seller}` : ''}`, href: `/orders/${orderId}` });
      await this.notices.tell(t, others.filter((id) => see.has(id)), said(`${cash}, `));
      await this.notices.tell(t, others.filter((id) => !see.has(id)), said(''));
    } catch (e) {
      this.logger.error(`Telling people about order ${orderId} failed: ${(e as Error).message}`);
    }
  }
}
