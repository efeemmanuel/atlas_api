/** What happened to a delivery, for the client whose goods they are: a time and a few words for each step. Never who is to blame, never a place of the rider's own stop. */
import type { DataSource } from 'typeorm';

export interface Step { at: Date; text: string }
const HELD: Record<string, string> = { traffic: 'Held up by traffic', checkpoint: 'Held up at a checkpoint', road_closed: 'A road is closed, taking another way', police: 'Held up at a checkpoint', bad_road: 'Held up by a bad road', breakdown: 'A problem with the vehicle', accident: 'A problem on the road', late_ahead: 'Running late' };
/** How it was handed over. */
export const PROOF: Record<string, string> = { code: 'code given', both: 'code given', signature: 'signed for', photo: 'without the code, a photo was taken', wrong_code: 'with a wrong code, a photo was taken' };

export async function stepsOf(db: Pick<DataSource, 'query'>, tenantId: string, shipmentId: string, placeName: (lat: number, lng: number) => Promise<string | null>): Promise<Step[]> {
  const [[s], events, road, visits, [loaded], [handed]] = await Promise.all([
    db.query(`SELECT s.created_at AS "createdAt", s.dispatched_at AS "dispatchedAt", s.delivered_at AS "deliveredAt", s.status::text AS status, split_part(coalesce(d.full_name, s.truck_driver, 'the rider'), ' ', 1) AS rider
                FROM shipments s LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, shipmentId]),
    db.query(`SELECT to_status AS "to", occurred_at AS at FROM shipment_events WHERE tenant_id = $1 AND shipment_id = $2 AND to_status IN ('dispatched','returned','cancelled') ORDER BY occurred_at`, [tenantId, shipmentId]),
    db.query(`SELECT coalesce(CASE WHEN kind IN ('stopped','off_route') THEN answer END, kind) AS what, started_at AS at, latitude::float8 AS lat, longitude::float8 AS lng FROM road_events WHERE tenant_id = $1 AND shipment_id = $2 ORDER BY started_at LIMIT 50`, [tenantId, shipmentId]),
    db.query(`SELECT at, reason FROM failed_visits WHERE tenant_id = $1 AND shipment_id = $2 ORDER BY at`, [tenantId, shipmentId]),
    db.query(`SELECT min(coalesce(happened_at, recorded_at)) AS at FROM custody_records WHERE tenant_id = $1 AND shipment_id = $2 AND kind = 'loading_confirmed'`, [tenantId, shipmentId]),
    db.query(`SELECT proof_method AS how FROM custody_records WHERE tenant_id = $1 AND shipment_id = $2 AND kind = 'delivered' ORDER BY recorded_at DESC LIMIT 1`, [tenantId, shipmentId]),
  ]);
  if (!s) return [];
  const steps: Step[] = [{ at: s.createdAt, text: 'Order received' }];
  if (loaded?.at) steps.push({ at: loaded.at, text: `Picked up by ${s.rider}` });
  const left = (events as { to: string; at: Date }[]).filter((e) => e.to === 'dispatched').map((e) => e.at);
  for (const [i, at] of (left.length ? left : s.dispatchedAt ? [s.dispatchedAt] : []).entries()) steps.push({ at, text: i ? 'On the way again' : `On the way with ${s.rider}` });
  for (const e of (road as { what: string; at: Date; lat: number | null; lng: number | null }[]).filter((e) => HELD[e.what]).slice(0, 5)) {
    const place = e.lat !== null && e.lng !== null && e.what !== 'late_ahead' ? await placeName(e.lat, e.lng) : null;
    steps.push({ at: e.at, text: `${HELD[e.what]}${place ? ` near ${place}` : ''}` });
  }
  for (const v of visits as { at: Date; reason: string }[]) steps.push({ at: v.at, text: `Couldn't deliver: ${v.reason.charAt(0).toLowerCase()}${v.reason.slice(1)}` });
  for (const e of (events as { to: string; at: Date }[]).filter((e) => e.to !== 'dispatched')) steps.push({ at: e.at, text: e.to === 'returned' ? 'Brought back' : 'Cancelled' });
  if (s.status === 'delivered' && s.deliveredAt) steps.push({ at: s.deliveredAt, text: `Delivered${PROOF[handed?.how] ? `, ${PROOF[handed.how]}` : ''}` });
  return steps.sort((a, b) => +new Date(a.at) - +new Date(b.at));
}
