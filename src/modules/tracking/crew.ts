/** Whose trip a delivery (`s`) is part of, in SQL: the vehicle, else the rider, else the phone of somebody from outside. */
export const crewOf = (s: string) => `coalesce(${s}.vehicle_id::text, ${s}.driver_id::text, nullif(${s}.truck_driver_phone, ''), ${s}.id::text)`;
export const CREW = crewOf('s');
/**
 * Other deliveries on the same trip that nobody can put in an order with this one: no place on the map, or a different route.
 * With any of these the time and the number are not sure.
 */
export const UNSURE = `(SELECT count(*)::int FROM shipments x WHERE x.tenant_id = s.tenant_id AND ${crewOf('x')} = ${CREW} AND x.id <> s.id AND x.status IN ('dispatched','in_transit')
   AND (x.route_id IS DISTINCT FROM s.route_id OR x.destination_address->>'latitude' IS NULL OR x.destination_address->>'longitude' IS NULL))`;

/**
 * The rider is on the way to this one now: nothing on the trip comes first (`s` a delivery, `a` its arrival). Whoever waits sees the rider on a map only then,
 * because a pin that moves also shows where everybody before them lives. Without a known order it counts only when it is the one thing on the trip.
 */
export const NEXT = `(CASE WHEN a.stops_before IS NOT NULL THEN a.stops_before = 0 AND ${UNSURE} = 0
  ELSE NOT EXISTS (SELECT 1 FROM shipments y WHERE y.tenant_id = s.tenant_id AND ${crewOf('y')} = ${CREW} AND y.id <> s.id AND y.status IN ('dispatched','in_transit')) END)`;
