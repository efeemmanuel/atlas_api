/**
 * ChainViewService: one batch or one order, every handover in order, with the quantity at each step,
 * who made and checked it, and the gap from the step before.
 *
 *   batch:  produced or bought → (per transfer) sent → received → (per shipment) loaded → delivered or back in stock,
 *           and whatever was counted, damaged, lost or found on the way
 *   order:  ordered → (per shipment) planned → loading checked → loaded → driver confirmed → delivered
 *
 * A gap is any drop from one step to the next (e.g. 60 sent, 55 received = −5).
 */
import { Injectable } from '@nestjs/common';
import { DataSource, In, Not } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { Batch } from '../inventory/entities/stock.entity';
import { Location } from '../locations/entities/location.entity';
import { Order, OrderLine } from '../orders/order.entity';
import { OrderErrors } from '../orders/orders.errors';
import { CustodyKind, CustodyRecord } from '../pod/pod.entity';
import { ProductionReceipt, ProductionStatus } from '../production/production-receipt.entity';
import { Shipment, ShipmentLine, ShipmentStatus } from '../shipments/shipment.entity';
import { Transfer, TransferLine, TransferStatus } from '../transfers/transfer.entity';
import { InventoryErrors } from '../inventory/inventory.errors';
import { Handover, HandoverStage, HandoverStatus } from './handover.entity';
import { round3 } from '../inventory/stock.service';

export interface ChainStep {
  step: string;
  reference: string;
  quantity: number | null;
  at: Date | string | null;
  where?: string | null;
  checked?: { handover: string; makerId: string; checkerId: string | null; rounds: number } | null;
  /** quantity minus the step before (negative = something went missing). */
  gap?: number | null;
  note?: string | null;
  /** The document behind it, e.g. transfer + its id. */
  doc?: { type: string; id: string };
}

@Injectable()
export class ChainViewService {
  constructor(private readonly dataSource: DataSource) {}

  async batch(tenantId: string, batchId: string, scope: BranchScope = 'all') {
    const m = this.dataSource.manager;
    const batch = await m.findOne(Batch, { where: { id: batchId, tenantId } });
    if (!batch) throw InventoryErrors.batchNotFound();
    const [receipts, transferLines, shipmentLines, others] = await Promise.all([
      m.find(ProductionReceipt, { where: { tenantId, batchId, status: ProductionStatus.POSTED }, order: { createdAt: 'ASC' } }),
      m.find(TransferLine, { where: { tenantId, batchId }, order: { createdAt: 'ASC' } }),
      m.createQueryBuilder(ShipmentLine, 'l').where('l.tenant_id = :tenantId', { tenantId }).andWhere(`l.batches @> :b::jsonb`, { b: JSON.stringify([{ batchId }]) }).getMany(),
      this.otherSteps(tenantId, batchId, scope),
    ]);
    const transfers = transferLines.length ? await m.find(Transfer, { where: { id: In(transferLines.map((l) => l.transferId)), status: Not(TransferStatus.CANCELLED) } }) : [];
    const shipments = shipmentLines.length ? await m.find(Shipment, { where: { id: In(shipmentLines.map((l) => l.shipmentId)) } }) : [];
    const handovers = await this.handoversFor(tenantId, [...receipts.map((r) => r.id), ...transfers.map((t) => t.id), ...shipments.map((s) => s.id)]);
    const names = await this.locationNames(tenantId);

    const steps: ChainStep[] = others;
    for (const r of receipts) {
      if (scopeHides(scope, r.branchId)) continue;
      steps.push({ step: 'produced', reference: r.number, quantity: r.quantity, at: r.createdAt, where: names.get(r.locationId), checked: checkOf(handovers, r.id, HandoverStage.PRODUCTION), doc: { type: 'production_receipt', id: r.id } });
    }
    for (const line of transferLines) {
      const t = transfers.find((x) => x.id === line.transferId);
      if (!t || scopeHides(scope, t.sourceBranchId, t.destinationBranchId)) continue;
      if (line.quantityDispatched != null) {
        steps.push({ step: 'sent', reference: t.number, quantity: line.quantityDispatched, at: t.dispatchedAt, where: names.get(t.sourceLocationId), checked: checkOf(handovers, t.id, HandoverStage.TRANSFER_DISPATCH), doc: { type: 'transfer', id: t.id } });
      }
      if (line.quantityReceived != null) {
        steps.push({
          step: 'received',
          reference: t.number,
          quantity: line.quantityReceived,
          at: t.receivedAt,
          where: names.get(t.destinationLocationId),
          checked: checkOf(handovers, t.id, HandoverStage.TRANSFER_RECEIVE),
          gap: round3(line.quantityReceived - (line.quantityDispatched ?? 0)),
          note: line.shortfallReason,
          doc: { type: 'transfer', id: t.id },
        });
      }
    }
    for (const line of shipmentLines) {
      const s = shipments.find((x) => x.id === line.shipmentId);
      if (!s || scopeHides(scope, s.branchId)) continue;
      const loaded = line.batches.filter((b) => b.batchId === batchId).reduce((t, b) => t + b.quantity, 0);
      steps.push({ step: 'loaded', reference: s.number, quantity: round3(loaded), at: s.dispatchedAt, where: names.get(s.originLocationId ?? ''), checked: checkOf(handovers, s.id, HandoverStage.SHIPMENT_LOADING), doc: { type: 'shipment', id: s.id } });
      if (line.quantityDelivered != null && line.batches.length === 1) {
        steps.push({ step: 'delivered', reference: s.number, quantity: line.quantityDelivered, at: s.deliveredAt, gap: round3(line.quantityDelivered - loaded), doc: { type: 'shipment', id: s.id } });
      }
    }
    steps.sort((a, b) => new Date(a.at ?? 0).getTime() - new Date(b.at ?? 0).getTime());
    return { batchId, batchNumber: batch.batchNumber, productId: batch.productId, steps, gaps: steps.filter((s) => (s.gap ?? 0) < 0) };
  }

  /** What only the stock ledger knows: first stock, bought, back in stock, and every correction. Voided receipts are left out. */
  private async otherSteps(tenantId: string, batchId: string, scope: BranchScope): Promise<ChainStep[]> {
    const rows: any[] = await this.dataSource.query(
      `SELECT m.type::text AS type, sum(m.quantity)::float8 AS quantity, m.occurred_at AS at, m.reason_code AS reason, m.note, m.source_type, m.source_id, l.name AS place, coalesce(g.number, a.number, s.number, pr.number, '') AS number
         FROM stock_movements m JOIN locations l ON l.id = m.location_id
         LEFT JOIN goods_receipts g ON m.source_type = 'goods_receipt' AND g.id = m.source_id
         LEFT JOIN stock_adjustments a ON m.source_type = 'stock_adjustment' AND a.id = m.source_id
         LEFT JOIN shipments s ON m.source_type = 'shipment' AND s.id = m.source_id
         LEFT JOIN production_receipts pr ON m.source_type = 'production_receipt' AND pr.id = m.source_id
        WHERE m.tenant_id = $1 AND m.batch_id = $2 AND m.type::text IN ('opening', 'receipt', 'return', 'adjustment', 'consumption') AND ($3::uuid[] IS NULL OR m.branch_id = ANY($3::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_movement_id = m.id)
        GROUP BY m.type, m.occurred_at, m.reason_code, m.note, m.source_type, m.source_id, l.name, g.number, a.number, s.number, pr.number`,
      [tenantId, batchId, scope === 'all' ? null : scope]);
    const STEP: Record<string, string> = { opening: 'first stock', receipt: 'bought', return: 'back in stock', consumption: 'used to make something' };
    return rows.map((r) => ({
      step: STEP[r.type] ?? (r.quantity > 0 ? 'found' : 'taken off'), reference: r.number, quantity: Math.abs(r.quantity), at: r.at, where: r.place,
      gap: r.type === 'adjustment' ? round3(r.quantity) : null, note: [r.reason, r.note].filter(Boolean).join(': ') || null, doc: { type: r.source_type, id: r.source_id },
    }));
  }

  async order(tenantId: string, orderId: string, scope: BranchScope = 'all') {
    const m = this.dataSource.manager;
    const order = await m.findOne(Order, { where: { id: orderId, tenantId } });
    if (!order || scopeHides(scope, order.branchId)) throw OrderErrors.notFound();
    const lines = await m.find(OrderLine, { where: { tenantId, orderId }, order: { lineNumber: 'ASC' } });
    const shipments = await m.find(Shipment, { where: { tenantId, orderId, status: Not(ShipmentStatus.CANCELLED) }, order: { createdAt: 'ASC' } });
    const shipmentLines = shipments.length ? await m.find(ShipmentLine, { where: { tenantId, shipmentId: In(shipments.map((s) => s.id)) } }) : [];
    const custody = shipments.length ? await m.find(CustodyRecord, { where: { tenantId, shipmentId: In(shipments.map((s) => s.id)) }, order: { recordedAt: 'ASC' } }) : [];
    const handovers = await this.handoversFor(tenantId, shipments.map((s) => s.id));
    const names = await this.locationNames(tenantId);

    const result = lines.map((ol) => {
      const steps: ChainStep[] = [{ step: 'ordered', reference: order.number, quantity: ol.quantity, at: order.createdAt }];
      for (const s of shipments) {
        const sl = shipmentLines.find((x) => x.shipmentId === s.id && x.orderLineId === ol.id);
        if (!sl) continue;
        const h = handovers.find((x) => x.sourceId === s.id && x.stage === HandoverStage.SHIPMENT_LOADING);
        steps.push({ step: 'planned', doc: { type: 'shipment', id: s.id }, reference: s.number, quantity: sl.quantityPlanned, at: s.createdAt });
        if (h) steps.push({ step: 'loading checked', doc: { type: 'shipment', id: s.id }, reference: h.number, quantity: h.lines.find((l) => l.key === sl.id)?.agreed ?? null, at: h.confirmedAt, where: names.get(h.locationId ?? ''), checked: checkOf(handovers, s.id, HandoverStage.SHIPMENT_LOADING) });
        if (sl.quantityLoaded != null) steps.push({ step: 'loaded', doc: { type: 'shipment', id: s.id }, reference: s.number, quantity: sl.quantityLoaded, at: s.dispatchedAt });
        const driver = custody.filter((c) => c.shipmentId === s.id && c.kind === CustodyKind.LOADING_CONFIRMED).pop();
        const qDriver = driver?.lines.find((l) => l.shipmentLineId === sl.id)?.quantity;
        if (qDriver != null) steps.push({ step: 'driver confirmed', doc: { type: 'shipment', id: s.id }, reference: s.number, quantity: qDriver, at: driver!.recordedAt });
        const delivered = custody.filter((c) => c.shipmentId === s.id && c.kind === CustodyKind.DELIVERED).pop();
        if (sl.quantityDelivered != null) {
          const why = delivered?.lines.find((l) => l.shipmentLineId === sl.id)?.reason ?? null;
          steps.push({ step: 'delivered', doc: { type: 'shipment', id: s.id }, reference: s.number, quantity: sl.quantityDelivered, at: s.deliveredAt, note: [delivered?.receiverName && `received by ${delivered.receiverName}`, why].filter(Boolean).join('; ') || null });
        }
      }
      // Gaps: each physical step (checked, loaded, driver confirmed, delivered) against the one before it on the same shipment.
      const physical = ['loading checked', 'loaded', 'driver confirmed', 'delivered'];
      for (let i = 1; i < steps.length; i++) {
        if (!physical.includes(steps[i].step)) continue;
        const prev = [...steps.slice(0, i)].reverse().find((p) => p.reference !== order.number && physical.includes(p.step) && sameShipment(p, steps[i], shipments, handovers));
        if (prev?.quantity != null && steps[i].quantity != null) steps[i].gap = round3(steps[i].quantity! - prev.quantity);
      }
      return { orderLineId: ol.id, lineNumber: ol.lineNumber, productId: ol.productId, steps };
    });
    const gaps = result.flatMap((r) => r.steps.filter((s) => (s.gap ?? 0) < 0).map((s) => ({ lineNumber: r.lineNumber, ...s })));
    return { orderId, number: order.number, status: order.status, lines: result, gaps };
  }

  private handoversFor(tenantId: string, ids: string[]) {
    if (ids.length === 0) return Promise.resolve([] as Handover[]);
    return this.dataSource.manager.find(Handover, { where: [{ tenantId, sourceId: In(ids), status: HandoverStatus.CONFIRMED }, { tenantId, resultId: In(ids), status: HandoverStatus.CONFIRMED }] });
  }

  private async locationNames(tenantId: string) {
    const rows = await this.dataSource.manager.find(Location, { where: { tenantId }, select: { id: true, name: true } });
    return new Map(rows.map((l) => [l.id, l.name]));
  }
}

/** The loading-check step carries the handover number; map it back to its shipment. */
function sameShipment(a: ChainStep, b: ChainStep, shipments: Shipment[], handovers: Handover[]) {
  const shipmentOf = (x: ChainStep) => shipments.find((s) => s.number === x.reference)?.id ?? handovers.find((h) => h.number === x.reference)?.sourceId;
  return shipmentOf(a) === shipmentOf(b);
}

function checkOf(handovers: Handover[], id: string, stage: HandoverStage) {
  const h = handovers.find((x) => (x.sourceId === id || x.resultId === id) && x.stage === stage);
  return h ? { handover: h.number, makerId: h.makerId, checkerId: h.checkerId, rounds: h.round } : null;
}

/** Hidden when none of the branches involved are in the user's scope. */
function scopeHides(scope: BranchScope, ...branches: string[]) {
  return scope !== 'all' && !branches.some((b) => scope.includes(b));
}
