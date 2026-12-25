/**
 * CostsService: what each delivery costs.
 *
 *   add      a cost on a shipment (not a cancelled one); currency from the business settings
 *   reverse  a reversing entry (opposite amount, linked, with a reason); once per entry
 *   list     a shipment's costs, total, and cost per unit delivered
 *   report   totals by branch / vehicle / driver / provider / type / month, within your branches
 *
 * Nothing is edited or deleted: totals are just the sum of all entries, reversals included.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { today } from '../inventory/stock.service';
import { SettingsService } from '../settings/settings.service';
import { ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { CostReportQuery, CreateCostDto, GroupBy } from './dto/cost.dto';
import { CostType, DeliveryCost } from './cost.entity';
import { CostErrors } from './costs.errors';

export const DEFAULT_COST_TYPES = ['Fuel', 'Driver allowance', 'Tolls and levies', 'Loading and offloading', 'Provider fee', 'Other'];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** SQL for the group key and its label, per groupBy. Fixed strings only, never user input. */
const GROUPS: Record<GroupBy, { key: string; label: string }> = {
  branch: { key: 's.branch_id::text', label: 'b.name' },
  vehicle: { key: 's.vehicle_id::text', label: 'v.registration_number' },
  driver: { key: 's.driver_id::text', label: 'd.full_name' },
  provider: { key: 's.provider_name', label: 's.provider_name' },
  type: { key: 'c.cost_type_id::text', label: 't.name' },
  month: { key: "to_char(c.cost_date, 'YYYY-MM')", label: "to_char(c.cost_date, 'YYYY-MM')" },
};

@Injectable()
export class CostsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(DeliveryCost) private readonly costs: Repository<DeliveryCost>,
    @InjectRepository(CostType) private readonly types: Repository<CostType>,
    private readonly shipments: ShipmentsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ============================================================== cost types

  async listTypes(tenantId: string) {
    let rows = await this.types.find({ where: { tenantId }, order: { name: 'ASC' } });
    if (rows.length === 0) {
      await this.types.createQueryBuilder().insert().values(DEFAULT_COST_TYPES.map((name) => ({ tenantId, name }))).orIgnore().execute();
      rows = await this.types.find({ where: { tenantId }, order: { name: 'ASC' } });
    }
    return rows;
  }

  async createType(user: AuthUser, name: string) {
    await this.listTypes(user.tenantId);
    await this.types.createQueryBuilder().insert().values({ tenantId: user.tenantId, name }).orIgnore().execute();
    return this.types.findOneByOrFail({ tenantId: user.tenantId, name });
  }

  // ================================================================== costs

  /** The shipment's entries (newest last), total, and cost per unit delivered. */
  async list(tenantId: string, shipmentId: string, scope: BranchScope = 'all') {
    const shipment = await this.shipments.get(tenantId, shipmentId, scope);
    const [entries, types] = await Promise.all([
      this.costs.find({ where: { tenantId, shipmentId }, order: { recordedAt: 'ASC' } }),
      this.listTypes(tenantId),
    ]);
    const reversed = new Set(entries.map((e) => e.reversesId).filter(Boolean));
    const total = round2(entries.reduce((t, e) => t + e.amount, 0));
    const unitsDelivered = shipment.lines.reduce((t, l) => t + (l.quantityDelivered ?? 0), 0);
    return {
      shipmentId,
      number: shipment.number,
      currency: entries[0]?.currency ?? (await this.settings.getOrganisation(tenantId)).currency,
      total,
      unitsDelivered,
      costPerUnit: unitsDelivered > 0 ? round2(total / unitsDelivered) : null,
      entries: entries.map((e) => ({ ...e, type: types.find((t) => t.id === e.costTypeId)?.name ?? null, reversed: reversed.has(e.id) })),
    };
  }

  async add(user: AuthUser, shipmentId: string, dto: CreateCostDto, scope: BranchScope = 'all') {
    const shipment = await this.shipments.get(user.tenantId, shipmentId, scope);
    if (shipment.status === ShipmentStatus.CANCELLED) throw CostErrors.shipmentCancelled(shipment.number);
    const type = (await this.listTypes(user.tenantId)).find((t) => t.id === dto.costTypeId && t.isActive);
    if (!type) throw CostErrors.typeNotFound();
    const currency = (await this.settings.getOrganisation(user.tenantId)).currency;
    const cost = await this.costs.save(
      this.costs.create({
        tenantId: user.tenantId,
        shipmentId,
        costTypeId: type.id,
        amount: round2(dto.amount),
        currency,
        costDate: dto.costDate ?? today(),
        receiptReference: dto.receiptReference || null,
        note: dto.note || null,
        recordedBy: user.userId,
      }),
    );
    await this.record(user, 'cost.recorded', shipmentId, { costId: cost.id, type: type.name, amount: cost.amount });
    return cost;
  }

  /** A linked entry with the opposite amount. The original stays as it is. */
  async reverse(user: AuthUser, shipmentId: string, costId: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw CostErrors.reasonRequired();
    await this.shipments.get(user.tenantId, shipmentId, scope);
    const reversal = await this.dataSource.transaction(async (manager) => {
      const original = await manager.findOne(DeliveryCost, { where: { id: costId, tenantId: user.tenantId, shipmentId }, lock: { mode: 'pessimistic_write' } });
      if (!original) throw CostErrors.notFound();
      if (original.tripMoneyId) throw CostErrors.undoOnTrip();
      if (original.reversesId) throw CostErrors.cannotReverseReversal();
      if (await manager.exists(DeliveryCost, { where: { tenantId: user.tenantId, reversesId: original.id } })) throw CostErrors.alreadyReversed();
      return manager.save(
        manager.create(DeliveryCost, {
          tenantId: user.tenantId,
          shipmentId,
          costTypeId: original.costTypeId,
          amount: -original.amount,
          currency: original.currency,
          costDate: today(),
          note: reason,
          reversesId: original.id,
          recordedBy: user.userId,
        }),
      );
    });
    await this.record(user, 'cost.reversed', shipmentId, { costId, reversalId: reversal.id, reason });
    return reversal;
  }

  // ================================================================= report

  /**
   * Totals per group for costs dated in the period, within the user's branches.
   * Units delivered count each shipment once per group (so a shipment with two cost types
   * counts its units once under each type, which is what "cost per unit" by type means).
   */
  async report(tenantId: string, q: CostReportQuery, scope: BranchScope = 'all') {
    const g = GROUPS[q.groupBy];
    const params: unknown[] = [tenantId, q.from ?? '1900-01-01', q.to ?? '2999-12-31'];
    let scopeSql = '';
    if (scope !== 'all') {
      params.push(scope);
      scopeSql = `AND s.branch_id = ANY($4::uuid[])`;
    }
    const rows: { key: string | null; label: string | null; shipment_id: string; amount: string; currency: string }[] = await this.dataSource.query(
      `SELECT ${g.key} AS key, ${g.label} AS label, c.shipment_id, SUM(c.amount)::text AS amount, MIN(c.currency) AS currency
         FROM delivery_costs c
         JOIN shipments s ON s.id = c.shipment_id AND s.tenant_id = c.tenant_id
         LEFT JOIN branches b ON b.id = s.branch_id
         LEFT JOIN vehicles v ON v.id = s.vehicle_id
         LEFT JOIN drivers d ON d.id = s.driver_id
         LEFT JOIN cost_types t ON t.id = c.cost_type_id
        WHERE c.tenant_id = $1 AND c.cost_date BETWEEN $2::date AND $3::date ${scopeSql}
        GROUP BY 1, 2, c.shipment_id`,
      params,
    );
    const units: { shipment_id: string; units: string }[] = rows.length
      ? await this.dataSource.query(
          `SELECT shipment_id, SUM(COALESCE(quantity_delivered, 0))::text AS units FROM shipment_lines
            WHERE tenant_id = $1 AND shipment_id = ANY($2::uuid[]) GROUP BY shipment_id`,
          [tenantId, [...new Set(rows.map((r) => r.shipment_id))]],
        )
      : [];
    const unitsOf = new Map(units.map((u) => [u.shipment_id, Number(u.units)]));

    const groups = new Map<string, { key: string | null; label: string; total: number; shipments: number; unitsDelivered: number }>();
    for (const r of rows) {
      const k = r.key ?? '';
      const gRow = groups.get(k) ?? { key: r.key, label: r.label ?? noLabel(q.groupBy), total: 0, shipments: 0, unitsDelivered: 0 };
      gRow.total = round2(gRow.total + Number(r.amount));
      gRow.shipments += 1;
      gRow.unitsDelivered += unitsOf.get(r.shipment_id) ?? 0;
      groups.set(k, gRow);
    }
    const data = [...groups.values()]
      .map((x) => ({ ...x, costPerUnit: x.unitsDelivered > 0 ? round2(x.total / x.unitsDelivered) : null }))
      .sort((a, b) => b.total - a.total);
    return {
      groupBy: q.groupBy,
      from: q.from ?? null,
      to: q.to ?? null,
      currency: rows[0]?.currency ?? (await this.settings.getOrganisation(tenantId)).currency,
      total: round2(data.reduce((t, x) => t + x.total, 0)),
      data,
    };
  }

  private record(user: AuthUser, action: string, shipmentId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'shipment', entityId: shipmentId, details });
  }
}

function noLabel(groupBy: GroupBy) {
  return { branch: 'No branch', vehicle: 'No own vehicle (external)', driver: 'No own driver (external)', provider: 'Own fleet', type: 'Unknown type', month: '' }[groupBy];
}
