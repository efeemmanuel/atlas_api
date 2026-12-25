# Handover, 25 Dec 2026: Sector packs rebuilt business by business

To the cloud session: read all of this before doing anything. **Do not write or push code until the owner approves the map in step 1.** Work on a branch from `dev`, open a PR to `dev`, and stop there. The local session will review it before anything is merged. `main` is for production only.

## The problem (in the owner's words, summarised)
- Atlas was built "at large and at random". Features belong to no pack, so they mix.
- Example: Chi Foods has only the **Logistics** pack. The platform admin ticked inventory, products, customers, transfers, stock counts and warehouses, and a **Supply chain** menu appeared. That must be impossible.
- Cause in code: menus show a screen whenever its feature (module) is on, whatever pack it belongs to (`atlas-web/src/lib/nav.ts`). Modules belong to no pack or business type (`atlas-api/src/modules/settings/catalog.ts`: `MODULES`, `PACKS`).
- The owner wants to pitch to **specific businesses** (for example in cold emails), not "everyone".

## The structure the owner wants
1. **Sector pack**: only three, Logistics, Supply chain and Analytics. Leave Analytics as it is for now.
2. **Business type** (the owner calls this the "feature"): chosen at onboarding inside a pack. A business can pick **one or more types in the same pack**.
3. **Sub-features**: switches that belong **only** to their business type. Dispatch sub-features never show under Transport, and the other way round.
4. Every business type has a **defined flow**, and every **combination** of types has a defined flow too.
5. The platform admin can only tick business types and sub-features of the packs that are on. Menus show by pack, business type and sub-feature, never because one module is on.

## Logistics: draft for the owner to approve

| | Dispatch riders | Transport company (people) | Haulage (goods by truck) |
|---|---|---|---|
| Who | Bike and van courier businesses | Bus companies, interstate travel | Intrastate, interstate and cross-border freight |
| Core | Riders, bikes or vans, customers | Buses, drivers, routes, terminals | Trucks, drivers, customers (shippers) |
| Flow | Request → assign a rider → pickup → drop-off with proof → charge | Schedule a trip → sell seats → board passengers → depart → arrive | Book a load → waybill → assign a truck → loading → transit with checkpoints → delivery with proof → invoice |
| Sub-features | Tracking link for the customer, delivery code, cash on delivery, rider pay per delivery, zones and prices | Seat booking, manifest, tickets, passenger live tracking, parcels on buses | Customer tracking, delivery costs, fuel and tolls, vehicle papers, border documents, multi-stop loads |
| Shared | Command centre, live map, vehicles, drivers, maintenance, reports | | |

- The owner stressed: **customers see where their goods or trip are in real time** (tracking).
- **Combined (e.g. Transport + Dispatch):** one fleet and command centre, each type keeping its own flow. A bus can carry parcels between terminals.

## Supply chain: to map next (the owner's message was cut off here)
- **"Own logistics"** is a business type or sub-feature **inside Supply chain**. It is separate from the Logistics pack's types: delivering its own orders.
- **Own production** is a type or sub-feature.
- **Warehouses are part of the flow, not a feature you tick.**
- The flow to cover: suppliers → goods in → warehouses and stock → production → orders → invoices → delivery.
- **Ask the owner to finish this part.**

## What to do, in order
1. Write a one-page map: **pack → business type → sub-features → flow**, including combined flows. Logistics first, then Supply chain. Get the owner's approval.
2. Only then, design the code change:
   - Catalogue: types and sub-features tied to packs.
   - Platform admin feature picker: only shows the packs that are on.
   - Onboarding: choose types.
   - Menus by type.
   - Flows.
   - Moving existing businesses over, without losing data.
3. Fix Chi Foods to match: Logistics, with the type the owner picks.

## State of the code (25 Dec)
- Both repos are on `dev`, everything merged and pushed:
  - atlas-api `c7fefe6`
  - atlas-web `903962c`
- Merged today:
  - Template warnings
  - Features follow packs (analytics, warnings, Ask Atlas, exports)
  - Driver filters
  - Users and access rename
  - Custom figures
  - Own alerts
  - Scheduled reports
  - Themed sign-in pages
- **Migrations needed before any shared or live server:**
  - `vehicle_positions`: raw_latitude, raw_longitude, snapped
  - The message template tables
  - `early_warnings.feature`
  - `custom_figures`
  - `figure_alerts`, `figure_alert_hits`
  - `report_schedules`, `report_files`
  - `organisation_settings.themed_sign_in`
- Chi Foods (test business) currency is NGN. Its features now: branches, fleet, reports, analytics, warnings, alerts, staff, assistant (shipments and costs are off).
- Test data left on purpose:
  - Custom figure "Service per day"
  - Ada's alert "Vehicle service bill"
  - Ada's scheduled report "Monday drivers"

## Owner's working rules
- Short, plain replies. Never fewer checks.
- Ask before adding packages.
- Report honestly what was tested and how.
- No AI or Claude attribution in commits or PRs.
- Multi-tenant: nothing hard-coded to one business.
- Hide screens a user lacks permission for, completely.
