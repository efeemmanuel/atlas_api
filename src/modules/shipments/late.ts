/**
 * Late: past the promised time and not delivered yet. One rule for every list, count, map, message and answer, so they never say different things.
 * The promised time is the last hour the business takes deliveries (Settings) on the last day of the delivery, in the business's own time zone.
 * A delivery that was only added after that hour has until the end of that day: it can't be late before anybody could carry it.
 * `s` is the name the shipments table has in the query. The settings are read once for the whole query, never for each delivery: say with `from` where they are.
 */
export interface SettingsOf { hour: string; zone: string }

/** organisation_settings is joined in the query, under this name. */
export const joined = (o: string): SettingsOf => ({ hour: `coalesce((${o}.settings->>'deliveriesUntil')::int, 18)`, zone: `coalesce(${o}.timezone, 'UTC')` });
/** The query is about one business; `tenant` is its parameter, such as $1. Nothing in it changes from row to row, so Postgres asks once. */
export const ofBusiness = (tenant: string): SettingsOf => ({
  hour: `coalesce((SELECT (z.settings->>'deliveriesUntil')::int FROM organisation_settings z WHERE z.tenant_id = ${tenant}), 18)`,
  zone: `coalesce((SELECT z.timezone FROM organisation_settings z WHERE z.tenant_id = ${tenant}), 'UTC')`,
});

const at = (s: string, hours: string, from: SettingsOf) => `((${s}.expected_delivery_to::timestamp + ${hours} * interval '1 hour') AT TIME ZONE ${from.zone})`;

export const dueAt = (s: string, from: SettingsOf) => `(CASE WHEN ${s}.created_at > ${at(s, from.hour, from)} THEN ${at(s, '24', from)} ELSE ${at(s, from.hour, from)} END)`;

/** Never null: a delivery nobody promised a day for is not late. */
export const isLate = (s: string, from: SettingsOf) => `(${s}.status IN ('draft','assigned','ready','dispatched','in_transit','delivery_failed') AND ${s}.expected_delivery_to IS NOT NULL AND ${dueAt(s, from)} < now())`;
