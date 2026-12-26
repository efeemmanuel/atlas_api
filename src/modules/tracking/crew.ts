/** Whose trip a delivery (`s`) is part of, in SQL: the vehicle, else the rider, else the phone of somebody from outside. */
export const crewOf = (s: string) => `coalesce(${s}.vehicle_id::text, ${s}.driver_id::text, nullif(${s}.truck_driver_phone, ''), ${s}.id::text)`;
export const CREW = crewOf('s');
/**
 * Other deliveries on the same trip that nobody can put in an order with this one: no place on the map, or a different route.
 * With any of these the time and the number are not sure.
 */
export const UNSURE = `(SELECT count(*)::int FROM shipments x WHERE x.tenant_id = s.tenant_id AND ${crewOf('x')} = ${CREW} AND x.id <> s.id AND x.status IN ('dispatched','in_transit')
   AND (x.route_id IS DISTINCT FROM s.route_id OR x.destination_address->>'latitude' IS NULL OR x.destination_address->>'longitude' IS NULL))`;
