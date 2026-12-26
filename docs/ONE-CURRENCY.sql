-- For a business whose currency was changed after it had orders or invoices, so its records say one currency and its settings another.
-- Only when the NUMBERS are right and just the currency beside them is wrong: nothing is converted.
-- Back up first. Put the name of the business in the first line, then: psql <database> -f docs/ONE-CURRENCY.sql
\set business 'Chi Foods Ltd'

BEGIN;
SELECT set_config('one.name', :'business', true) AS business;
DO $$
DECLARE t text; n int; own text; who uuid;
BEGIN
  -- Stops, and changes nothing, when no business or more than one has this name.
  SELECT tenant_id, currency INTO STRICT who, own FROM organisation_settings WHERE trading_name = current_setting('one.name');
  FOREACH t IN ARRAY ARRAY['orders', 'sales_invoices', 'sales_payments', 'delivery_costs', 'trip_money', 'vehicle_hires', 'vehicle_service_records', 'cash_collections', 'cash_handovers', 'cash_payouts'] LOOP
    EXECUTE format('UPDATE %I SET currency = $1 WHERE tenant_id = $2 AND currency <> $1', t) USING own, who;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '%: % now in %', t, n, own;
  END LOOP;
END $$;
COMMIT;
