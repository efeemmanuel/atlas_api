/**
 * One day's deliveries, each with everything a dispatcher needs in a single row: who it is for, who carries it
 * on what, the items, the address and where it stands. Today also shows what is still open from earlier days.
 */
import { OTHERS_FIRST } from '../tracking/crew';
import { TELLS_RECEIVERS } from '../delivery-updates/told-to';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { BranchScope } from '../access/access.service';
import { SettingsService } from '../settings/settings.service';
import { holderOf } from './holder';
import { isLate, ofBusiness } from './late';
import { ShipmentErrors } from './shipments.errors';
import { DayQuery } from './dto/shipment.dto';

const SHOW: Record<NonNullable<DayQuery['show']>, string> = {
  waiting: `d.status IN ('draft','assigned','ready')`,
  on_road: `d.status IN ('dispatched','in_transit')`,
  delivered: `d.status = 'delivered'`,
  failed: `d.status IN ('delivery_failed','returned')`,
  late: 'd.late',
};
const MOST = 300;

@Injectable()
export class DeliveriesService {
  constructor(@InjectDataSource() private readonly db: DataSource, private readonly settings: SettingsService) {}

  /** Who has the goods and the money of one delivery now. */
  async holder(tenantId: string, id: string, access: Map<string, BranchScope>, scope: BranchScope, hidden: string[] = []) {
    const x = await holderOf(this.db, tenantId, id, scope, { money: access.has('cash.view') && !hidden.includes('prices'), riders: access.has('fleet.view'), clients: access.has('partners.view') });
    if (!x) throw ShipmentErrors.notFound();
    return x;
  }

  async day(tenantId: string, q: DayQuery, access: Map<string, BranchScope>, scope: BranchScope, hidden: string[] = []) {
    const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    /** Names only for people who may see those records. */
    const sees = (p: string) => access.has(p);
    const params = [tenantId, scope === 'all' ? null : scope, q.branchId ?? null, q.day ?? null, sees('partners.view'), sees('fleet.view'), sees('fleet.view')];
    const all = `
      WITH clock AS (SELECT ${TELLS_RECEIVERS} AS receivers, timezone, (now() AT TIME ZONE timezone)::date AS today, coalesce($4::date, (now() AT TIME ZONE timezone)::date) AS day FROM organisation_settings o WHERE tenant_id = $1),
      hours AS (SELECT day::timestamp AT TIME ZONE timezone AS starts, (day + 1)::timestamp AT TIME ZONE timezone AS ends FROM clock),
      d AS (
        SELECT s.id, s.number, s.status, s.branch_id AS "branchId", s.expected_delivery_to::text AS "dueBy", s.dispatched_at AS "dispatchedAt", s.delivered_at AS "deliveredAt", s.created_at AS "createdAt", clock.today, ${isLate('s', ofBusiness('$1'))} AS late,
               s.receiver_name AS receiver, s.receiver_phone AS "receiverPhone", s.pickup_address AS "pickupAddress", s.destination_address AS "destinationAddress", s.provider_name AS provider,
               CASE WHEN $5 THEN c.id END AS "customerId", CASE WHEN $5 THEN c.name END AS customer, CASE WHEN $6 THEN w.id END AS "driverId", coalesce(CASE WHEN $6 THEN w.full_name END, s.truck_driver) AS driver, CASE WHEN $7 THEN v.id END AS "vehicleId", coalesce(CASE WHEN $7 THEN v.registration_number END, s.truck_plate) AS vehicle, coalesce(CASE WHEN $7 THEN v.type::text END, s.truck_type) AS "vehicleType",
               a.arrives_at AS "arrivesAt", a.stops_before AS "stopsBefore", s.customer_answer AS answer,
               s.status IN ('assigned','ready','dispatched','in_transit') AND c.updates_by IS DISTINCT FROM 'none' AND (clock.receivers OR c.id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM tracking_links tl WHERE tl.shipment_id = s.id AND tl.told_at IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM customer_messages cm WHERE cm.shipment_id = s.id AND cm.status = 'sent') AS untold, CASE WHEN clock.receivers THEN s.id ELSE c.id END AS "tellId",
               nullif(coalesce(s.collect_goods, 0) + CASE WHEN s.fee_from = 'receiver' THEN coalesce(s.charge, 0) ELSE 0 END, 0)::float8 AS "collectAtDoor",
               (SELECT coalesce(json_agg(json_build_object('name', coalesce(x.description, 'Item ' || x.line_number), 'quantity', coalesce(x.quantity_loaded, x.quantity_planned)::float) ORDER BY x.line_number), '[]')
                  FROM shipment_lines x WHERE x.shipment_id = s.id AND x.tenant_id = $1) AS items
          FROM shipments s CROSS JOIN clock
          LEFT JOIN partners c ON c.id = s.customer_partner_id AND c.tenant_id = $1
          LEFT JOIN drivers w ON w.id = s.driver_id AND w.tenant_id = $1
          LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = $1
          LEFT JOIN shipment_arrivals a ON a.shipment_id = s.id AND a.checked_at > now() - interval '20 minutes' AND s.status IN ('dispatched','in_transit')
         WHERE s.tenant_id = $1 AND s.status <> 'cancelled' AND ($2::uuid[] IS NULL OR s.branch_id = ANY($2)) AND ($3::uuid IS NULL OR s.branch_id = $3)
           -- Only what is open or ended that day, found by index: a year of finished deliveries stays unread. The exact rule is the next one.
           AND (s.status IN ('draft','assigned','ready','dispatched','in_transit','delivery_failed') OR (s.delivered_at >= (SELECT starts FROM hours) AND s.delivered_at < (SELECT ends FROM hours))
                OR (s.updated_at >= (SELECT starts FROM hours) AND s.updated_at < (SELECT ends FROM hours)))
           AND (CASE WHEN s.status IN ('delivered','returned') THEN (coalesce(s.delivered_at, s.updated_at) AT TIME ZONE clock.timezone)::date = clock.day
                     ELSE s.expected_delivery_to = clock.day OR (clock.day = clock.today AND (s.expected_delivery_to < clock.day OR s.expected_delivery_to IS NULL OR s.dispatched_at IS NOT NULL)) END)
      )`;
    const search = term ? `(d.number ILIKE $8 OR d.receiver ILIKE $8 OR ${hidden.includes('customers') ? '' : 'd."receiverPhone" ILIKE $8 OR'} d.customer ILIKE $8 OR d.driver ILIKE $8 OR d.vehicle ILIKE $8 OR concat_ws(' ', d."destinationAddress"->>'line1', d."destinationAddress"->>'city') ILIKE $8)` : 'true';
    const withTerm = term ? [...params, term] : params;
    const [{ proofOfDeliveryRequired }, [counts], data] = await Promise.all([
      this.settings.getOperational(tenantId),
      this.db.query(`${all} SELECT count(*)::int AS "all", ${Object.entries(SHOW).map(([k, w]) => `count(*) FILTER (WHERE ${w})::int AS ${k}`).join(', ')}, count(*) FILTER (WHERE d.status = 'draft')::int AS unassigned, count(DISTINCT d."tellId") FILTER (WHERE d.untold)::int AS untold FROM d WHERE ${search}`, withTerm),
      this.db.query(
        `${all} SELECT d.* FROM d WHERE ${search} AND ${q.show ? SHOW[q.show] : 'true'}
         ORDER BY CASE d.status WHEN 'draft' THEN 0 WHEN 'delivery_failed' THEN 1 WHEN 'assigned' THEN 2 WHEN 'ready' THEN 2 WHEN 'delivered' THEN 4 WHEN 'returned' THEN 4 ELSE 3 END, d."dueBy" NULLS LAST, d."createdAt" LIMIT ${MOST}`,
        withTerm,
      ),
    ]);
    return { counts, proofRequired: proofOfDeliveryRequired, data: data.map(({ today: _, tellId: __, ...row }: { today: string; tellId: string }) => row) };
  }
}
