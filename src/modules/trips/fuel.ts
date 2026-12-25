/** Fuel bought against the distance driven. Fixed sums; without enough to go by it says what is missing, and never who is to blame. */

export interface Fuel {
  litres: number | null; km: number | null;
  /** Where the distance comes from. */
  kmFrom: 'odometer' | 'route' | 'positions' | null;
  /** Km one litre should give, and where that comes from: typed on the vehicle, or its own earlier trips. */
  perLitre: number | null; perLitreFrom: 'vehicle' | 'learned' | null;
  expected: number | null;
  verdict: 'fine' | 'high' | 'unknown';
  missing: ('km' | 'litres' | 'perLitre')[];
}
/** Fewer litres than this above the expected say nothing: a tank isn't filled to the same line each time. */
const LEAST_LITRES = 5;
const r1 = (n: number) => Math.round(n * 10) / 10;

export function judgeFuel(x: { litres: number | null; km: number | null; kmFrom: Fuel['kmFrom']; typed: number | null; learned: number | null; extraPercent: number }): Fuel {
  const perLitre = x.typed ?? x.learned;
  const missing: Fuel['missing'] = [...(x.km ? [] : ['km' as const]), ...(x.litres ? [] : ['litres' as const]), ...(perLitre ? [] : ['perLitre' as const])];
  const expected = x.km && perLitre ? r1(x.km / perLitre) : null;
  const high = expected !== null && !!x.litres && x.litres > expected * (1 + x.extraPercent / 100) && x.litres - expected >= LEAST_LITRES;
  return { litres: x.litres, km: x.km, kmFrom: x.km ? x.kmFrom : null, perLitre: perLitre && r1(perLitre), perLitreFrom: x.typed ? 'vehicle' : x.learned ? 'learned' : null, expected, verdict: missing.length ? 'unknown' : high ? 'high' : 'fine', missing };
}

/** Each trip of a business with its km by the odometer and its litres by checked receipts. $1 the business. A trip is its route, or its shipment. */
export const TRIP_FUEL = `SELECT r.trip, r.vehicle_id, r.at, r.km, m.litres FROM (
    SELECT coalesce(route_id, shipment_id) AS trip, min(vehicle_id::text)::uuid AS vehicle_id, max(created_at) AS at, max(km) FILTER (WHERE kind = 'end') - max(km) FILTER (WHERE kind = 'start') AS km
      FROM trip_readings WHERE tenant_id = $1 GROUP BY 1) r
  JOIN (SELECT coalesce(route_id, shipment_id) AS trip, sum(litres)::float8 AS litres FROM trip_money WHERE tenant_id = $1 AND kind = 'spent' AND status = 'counted' AND litres > 0 GROUP BY 1) m ON m.trip = r.trip
 WHERE r.km > 0`;
/** What a vehicle does on a litre, from at least three other trips. $1 the business, $2 the vehicle, $3 the trip that is looked at (left out). */
export const LEARNED = `SELECT CASE WHEN count(*) >= 3 THEN sum(km)::float8 / sum(litres) END AS "perLitre" FROM (${TRIP_FUEL}) f WHERE f.vehicle_id = $2::uuid AND f.trip IS DISTINCT FROM $3::uuid AND f.at > now() - interval '180 days'`;
