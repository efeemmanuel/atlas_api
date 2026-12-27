/** Closing the day: what every rider still has and what waits for the office, with pay and bills only for whoever may see them. */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { openOf, ridersOf, unpricedOf } from './close';

@Injectable()
export class CloseDayService {
  constructor(private readonly db: DataSource, private readonly access: AccessService) {}

  async close(user: AuthUser, q: { branchId?: string }) {
    const rights = await this.access.getAccess(user.tenantId, user.userId), scope = await this.access.requireScope(user, 'cash.view'), where = { ...q, scope };
    // Sums over branches somebody may not see the pay or the bills of stay out altogether.
    const sees = (key: string) => {
      const s = rights.get(key), asked = q.branchId ? [q.branchId] : scope;
      return !!s && (s === 'all' || (asked !== 'all' && asked.every((b) => s.includes(b))));
    };
    const [[o], riders, open, unpriced] = await Promise.all([this.db.query('SELECT currency FROM organisation_settings WHERE tenant_id = $1', [user.tenantId]), ridersOf(this.db, user.tenantId, where), openOf(this.db, user.tenantId, where), unpricedOf(this.db, user.tenantId, where)]);
    const pay = sees('cash.payout'), bills = sees('invoices.view');
    return {
      unpriced: bills ? unpriced : [],
      currency: o.currency, riders: riders.map((r) => (pay ? r : { ...r, earned: null, owed: null })),
      open: { ...open, ...(!pay && { riders: null, riderSum: null }), ...(!bills && { bills: null, billSum: null, unpriced: null }) },
    };
  }
}
