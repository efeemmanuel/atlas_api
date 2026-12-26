/**
 * Late: past the promised time and not delivered yet. One rule for every list, count, map, message and answer, so they never say different things.
 * The promised time is the last hour the business takes deliveries (Settings) on the last day of the delivery, in the business's own time zone.
 * A delivery that was only added after that hour has until the end of that day: it can't be late before anybody could carry it.
 * Both take the name the shipments table has in the query.
 */
const at = (s: string, hours: string) => `((${s}.expected_delivery_to::timestamp + ${hours} * interval '1 hour') AT TIME ZONE coalesce((SELECT z.timezone FROM organisation_settings z WHERE z.tenant_id = ${s}.tenant_id), 'UTC'))`;
const UNTIL = (s: string) => `coalesce((SELECT (z.settings->>'deliveriesUntil')::int FROM organisation_settings z WHERE z.tenant_id = ${s}.tenant_id), 18)`;

export const dueAt = (s = 's') => `(CASE WHEN ${s}.created_at > ${at(s, UNTIL(s))} THEN ${at(s, '24')} ELSE ${at(s, UNTIL(s))} END)`;

/** Never null: a delivery nobody promised a day for is not late. */
export const isLate = (s = 's') => `(${s}.status IN ('draft','assigned','ready','dispatched','in_transit','delivery_failed') AND ${s}.expected_delivery_to IS NOT NULL AND ${dueAt(s)} < now())`;
