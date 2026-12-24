/**
 * What a device downloads to work offline, limited to the user's branches (OFF-6):
 *   products and units (business-wide), locations, adjustment reasons, shipment reasons,
 *   open transfers and open shipments with their lines.
 * `since` sends only products and locations changed after that time; open work is always sent whole
 * (it is small and it must be current).
 * Sections the user has no permission for are left out.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';

@Injectable()
export class ReferenceService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
  ) {}

  async get(user: AuthUser, since?: string) {
    const t = user.tenantId;
    const scopeOf = (p: string) => this.access.requireScope(user, p).catch(() => null);
    const [inv, transfers, shipments] = await Promise.all([scopeOf('inventory.view'), scopeOf('transfers.view'), scopeOf('shipments.view')]);
    const b = (s: BranchScope) => (s === 'all' ? null : s);
    const q = (sql: string, params: unknown[]) => this.dataSource.query(sql, params);
    const changed = since ? `AND updated_at > $2` : '';

    const [products, units, locations, adjustmentReasons, shipmentReasons, openTransfers, openShipments] = await Promise.all([
      inv || shipments
        ? q(`SELECT id, sku, name, unit_code AS "unitCode", is_batch_tracked AS "isBatchTracked", has_expiry AS "hasExpiry", status, updated_at AS "updatedAt"
               FROM products WHERE tenant_id = $1 ${changed} ORDER BY name`, since ? [t, since] : [t])
        : null,
      inv || shipments ? q(`SELECT code, name, allows_decimals AS "allowsDecimals" FROM units WHERE tenant_id = $1 ORDER BY code`, [t]) : null,
      inv
        ? q(`SELECT id, code, name, type, branch_id AS "branchId", status, updated_at AS "updatedAt" FROM locations
              WHERE tenant_id = $1 ${since ? 'AND updated_at > $3' : ''} AND ($2::uuid[] IS NULL OR branch_id = ANY($2)) ORDER BY name`, since ? [t, b(inv), since] : [t, b(inv)])
        : null,
      inv ? q(`SELECT id, name, is_active AS "isActive" FROM adjustment_reasons WHERE tenant_id = $1 ORDER BY name`, [t]) : null,
      shipments ? q(`SELECT id, kind, name, is_active AS "isActive" FROM shipment_reasons WHERE tenant_id = $1 ORDER BY name`, [t]) : null,
      transfers
        ? q(`SELECT t.id, t.number, t.status, t.source_location_id AS "sourceLocationId", t.destination_location_id AS "destinationLocationId",
                    json_agg(json_build_object('id', l.id, 'lineNumber', l.line_number, 'productId', l.product_id, 'batchId', l.batch_id,
                      'quantity', l.quantity_requested, 'quantityDispatched', l.quantity_dispatched) ORDER BY l.line_number) AS lines
               FROM transfers t JOIN transfer_lines l ON l.transfer_id = t.id
              WHERE t.tenant_id = $1 AND t.status IN ('confirmed','dispatched')
                AND ($2::uuid[] IS NULL OR t.source_branch_id = ANY($2) OR t.destination_branch_id = ANY($2))
              GROUP BY t.id ORDER BY t.number`, [t, b(transfers)])
        : null,
      shipments
        ? q(`SELECT s.id, s.number, s.status, s.branch_id AS "branchId", s.receiver_name AS "receiverName", s.expected_delivery_to AS "expectedDeliveryTo",
                    json_agg(json_build_object('id', l.id, 'lineNumber', l.line_number, 'productId', l.product_id, 'description', l.description,
                      'quantityPlanned', l.quantity_planned, 'quantityLoaded', l.quantity_loaded) ORDER BY l.line_number) AS lines
               FROM shipments s JOIN shipment_lines l ON l.shipment_id = s.id
              WHERE s.tenant_id = $1 AND s.status IN ('assigned','ready','dispatched','in_transit','delivery_failed')
                AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2))
              GROUP BY s.id ORDER BY s.number`, [t, b(shipments)])
        : null,
    ]);
    return { generatedAt: new Date().toISOString(), since: since ?? null, products, units, locations, adjustmentReasons, shipmentReasons, openTransfers, openShipments };
  }
}
