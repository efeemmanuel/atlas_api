# Database changes in `feature/models-per-pack`

Made by building one empty database from `dev` and one from this branch, and comparing them. The database still uses `synchronize`, so a start makes the
tables and columns by itself. Section 1 is the only part to do by hand. Before a shared or live server, all of this becomes a real migration.

## 1. Before the first start (only where there is data to keep)
Back up first. Run this once, while the API is stopped and **before** it starts on the new code. It does nothing on a database without such records.

```sql
BEGIN;
-- Invoices already emailed keep their date. The first start removes emailed_at.
ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS sent jsonb NOT NULL DEFAULT '[]';
UPDATE sales_invoices SET sent = jsonb_build_array(jsonb_build_object('what', 'invoice', 'by', 'email', 'at', emailed_at))
 WHERE emailed_at IS NOT NULL AND sent = '[]';
-- Goods held by a loss report nobody decided: that screen is gone, so nothing else would free them.
UPDATE stock_balances b SET reserved = greatest(0, b.reserved - h.quantity), updated_at = now()
  FROM (SELECT r.tenant_id, r.location_id, l.product_id, l.batch_id, sum(-l.change) AS quantity
          FROM loss_reports r JOIN loss_report_lines l ON l.report_id = r.id AND l.tenant_id = r.tenant_id
         WHERE r.status IN ('to_confirm', 'to_approve') AND l.change < 0 GROUP BY 1, 2, 3, 4) h
 WHERE b.tenant_id = h.tenant_id AND b.location_id = h.location_id AND b.product_id = h.product_id AND b.batch_id IS NOT DISTINCT FROM h.batch_id;
UPDATE loss_reports SET status = 'cancelled' WHERE status IN ('to_confirm', 'to_approve');
COMMIT;
```

Only where an earlier version of this branch has already run (kinds of business had other names for a while):

```sql
UPDATE tenant_setups SET models = array_replace(array_replace(models, 'transport', 'haulage'), 'goods_owner', 'own_logistics');
UPDATE pack_requests SET model = 'haulage' WHERE model = 'transport';
UPDATE pack_requests SET model = 'own_logistics', pack = 'supply_chain' WHERE model = 'goods_owner';
```
A business that was `goods_owner` also needs the Supply chain pack: set it on its "Packs & plan" screen.

## 2. New tables
Each also has `id`, `created_at` and `updated_at`.

| Table | Columns | Indexes |
|---|---|---|
| `waybills` | tenant_id, shipment_id, number (20), weight_kg, declared_value, note (500), crosses_border (false), papers jsonb (`[]`), made_by | unique (shipment_id), unique (tenant_id, number), tenant_id |
| `checkpoints` | tenant_id, shipment_id, position, name (80), kind (12, `town`), latitude, longitude, passed_at, passed_how (8), passed_by, note (300) | tenant_id, (tenant_id, shipment_id) |
| `load_counts` | tenant_id, shipment_id, at (9), lines jsonb, by_user, note (300) | tenant_id, (tenant_id, shipment_id) |
| `pack_requests` (no `updated_at`) | tenant_id, pack (20), model (30), note (500), status (12, `waiting`), answer (500), price, asked_by, decided_by, decided_at | (tenant_id, created_at), unique (tenant_id, pack) while waiting |

## 3. Changed tables

| Table | Change |
|---|---|
| `tenant_setups` | new `models varchar(30)[]` (`{}`). `model` stays for now and is emptied into `models` at the start |
| `sales_invoices` | new `sent jsonb` (`[]`), new `share_token varchar(43)` with a unique index. **`emailed_at` removed** (section 1 keeps the dates) |
| `sales_invoice_lines` | new `shipment_id uuid`, indexed |
| `shipments` | new `truck_driver_email varchar(254)` |
| `tracking_links` | new `regular_off boolean` (false) |
| `customer_messages` | new `latitude`, `longitude`, `turn integer` (0). The unique index (shipment_id, moment) becomes (shipment_id, moment, channel, turn) |
| `organisation_settings` | **`sector_preset` and its type removed** (packs replaced it). Another default for `settings`: new `approvals`, `teamSize`, `countTwice`, `borderPapers`, `cashSecondCountFrom`, `customerUpdatesEvery`; gone: the settings for handovers, loss reports, surprise counts and apart count stages |

## 4. Data the API changes by itself at the start
- `tenant_setups.model` moves into `models`.
- `customerUpdatesBy` in the settings becomes a list (`"email"` to `["email"]`).
- The features `purchasing`, `counts`, `stock_records`, `transfers`, `ai_orders` and `ai_paperwork` leave businesses, packs, plans and setups.
- Whoever has vehicles gets `hires`, whoever has deliveries gets `routes` and `cash`, once.
- Every stored pack loses the features of other packs, and so do its businesses. Written in the activity of each business that lost something. Its records stay.
- Roles move from permissions version 20 to 22, keeping what they could do.

## 5. Tables nothing uses any more
The start leaves them alone, with everything in them. Drop them only after a backup and when the owner says so:
`handovers`, `handover_counts`, `stock_counts`, `stock_count_lines`, `stock_count_events`, `loss_reports`, `loss_report_lines`, `loss_photos`, `surprise_counts`, `order_captures`, `document_captures`, `sync_actions`.

**Don't drop `stock_counts*`, `loss_*` and `surprise_counts` yet**: loss reports and surprise counts come back as a tick under Supply chain.

Types that go with them: `handovers_stage_enum`, `handovers_status_enum`, `order_captures_status_enum`, `document_capture_status`, `document_captures_kind_enum`, `sync_actions_status_enum`.
