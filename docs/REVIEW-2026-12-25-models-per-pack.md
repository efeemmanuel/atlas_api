# Review of `feature/models-per-pack` (atlas-api and atlas-web), 25 Dec 2026

To the cloud session:
- **Do not merge this branch to dev.** Rework it on the same branch, then stop. The local session will review it again before any merge.
- Read `HANDOVER-2026-12-25-sector-packs.md` first: it holds the owner's design.
- **Before writing code, get the owner's approval of the map:** pack → kinds of business → sub-features → flows.

## Checks done (on a separate copy)
- Type check passes in both repos. Lint passes in the web app.
- Tests: in the full run, 20 tests in `integrations.db` and `dashboard` failed. Run alone, all 22 pass, on the branch and on dev alike.
  - They look flaky when run together. Please find out why, probably shared test databases or run order, and fix it.
- Not opened in the browser.

## What is right (keep it)
- Kinds of business live inside a pack.
- Each kind has starting features with "what you lose without it" text.
- Analytics goes on top of the other packs.
- Requests for another pack.
- Customers are told where their goods are.
- Vehicle rent, cash on delivery and profit reach Analytics.

## What must change

1. **Allow more than one kind of business in the same pack.** Today `platform-tenants.service.ts` throws `ONE_MODEL` ("Choose one kind of business for …").
   - The owner wants to combine kinds, e.g. Dispatch riders + Transport company.
   - Each kind keeps its own sub-features.
   - Define the shared flow for each combination: one fleet and command centre, each kind's own flow, and e.g. parcels carried on a bus between terminals.

2. **Logistics must have the owner's three kinds:**
   - **Dispatch riders:** bike and van couriers. Request → assign rider → pickup → drop-off with proof → charge.
   - **Transport company (moves PEOPLE):** buses and interstate travel. Routes, terminals, trips, seat booking, tickets, a passenger manifest, boarding, depart/arrive, and live trip status for passengers. **This does not exist yet.**
   - **Haulage / logistics company (moves GOODS):** trucks, within a state, between states and across borders. Book load → waybill → assign truck → loading → transit with checkpoints → delivery with proof → invoice.
   - Today's "Transport company" (loads between towns) is really **Haulage**: rename it.
   - **"Business that sends goods":** ask the owner whether it stays in Logistics or moves to Supply chain as its own logistics.

3. **Sub-features belong to ONE kind only.** A dispatch sub-feature must never show under Transport, and the other way round.
   - Only what truly all kinds share sits in a "shared" group: command centre, live map, vehicles, drivers, maintenance, reports.
   - Each kind needs its own flow, not one shared delivery flow.

4. **Supply chain needs more than "Small business owner."**
   - Map the full flow: suppliers → goods in → warehouses and stock → production → orders → invoices → delivery.
   - Add **Own logistics** (delivering its own orders: separate from the Logistics pack's kinds) and **Own production** as kinds or sub-features.
   - **Warehouses are part of the flow, not a feature you tick.**
   - The owner hasn't finished describing supply chain: **ask before building it.**

5. **Confirm removals with the owner before deleting.** The branch deletes stock counts, transfers, AI orders, AI paperwork, chain of custody (handovers), offline sync and loss protection, about 6,000 lines.
   - List each one to the owner with what it did. Remove only those approved.
   - Say what happens to existing data in those tables. Note that the database is in sync mode.

6. **Change the platform "Edit pack" screen** (`app/platform/(in)/packs/[id]` and `pack-form.tsx`). Today it is one flat list of every feature, so Products, Warehouses and Inventory can be ticked on Logistics. That is the bug the owner hit: a Supply chain menu appeared under a Logistics-only business. It must become:
   1. Pack: name, picture, colour (as now).
   2. Its kinds of business, each opening its own sub-features.
   3. A shared group.
   - Features of another pack can never be ticked.
   - Menus show by pack, kind and sub-feature, never because one module happens to be on.
   - Packs live in the `sector_packs` table and can be edited. Make sure stored packs can't carry another pack's features: clean up existing rows, including the Logistics pack that now has Products, Warehouses and Inventory ticked.

## Also
- Fix Chi Foods (the test business) to match once agreed: Logistics, with the kind the owner picks.
- **List every new table and column needing a migration** before any shared or live server.
- Owner's rules:
  - Short, plain replies.
  - Ask before adding packages.
  - Report honestly what was tested.
  - No AI attribution in commits.
  - Nothing hard-coded to one business.
