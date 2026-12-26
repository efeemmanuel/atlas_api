# Atlas API: rules for every session

Project Atlas: a multi-tenant logistics and supply-chain SaaS for Nigeria. NestJS 11, TypeORM 0.3,
Postgres, JWT, Swagger. The web app is the separate repo `efeemmanuel/atlas-frontend`.

## How to work
- Keep it simple: use built-in Nest packages (ConfigModule/ConfigService, class-validator DTOs,
  built-in exceptions). No new packages or abstractions without asking the owner first.
- Errors are built-in Nest exceptions with `{ code, message }`; one `<module>.errors.ts` per module.
- Plain, short replies. Never fewer checks: `npx tsc --noEmit -p tsconfig.json`, the changed module's
  specs, then the full `npx jest` once before pushing. Say honestly what was and wasn't tested.
- Branches: `dev` is the test line, `main` is production only. Start every feature or fix branch from the latest `dev` and open pull requests against `dev`.
  Never push, merge or open a pull request to `main`: `dev` moves there only when the owner says it is ready for production. No Claude/AI attribution in commits or PRs.
- Test data uses human names only. Never commit `.env` or secrets (only `.env.example`).
- The database uses `synchronize` for now (no migrations yet). Move to migrations before any shared or
  live server.

## Patterns
- Every table is per tenant (`tenant_id`); never return or change another tenant's rows.
- Guards in order: Throttler, JwtAuthGuard, ModuleGuard (`@RequireModule`), PermissionGuard
  (`@RequirePermission`). Branch scope: `AccessService.requireScope(user, perm)` gives 'all' or branch ids.
- `modules/platform` is for the people who run Atlas: own table, sign-in and tokens (`@Platform()` routes). Only they create
  businesses, set packs, plans, features and limits, and suspend. Each has platform roles (`platform-permissions.ts`): every platform
  route names what it needs with `@PlatformCan('plans.manage')`, and inside a business (x-atlas-tenant header) their roles let them only look, or change things too. A user id in a record may be a platform admin's: join `platform_admins` where names are shown.
- A new business starts with ready-made roles (`access/starter-roles.ts`), usual units (`STARTER_UNITS`) and a signature as proof of delivery, so it works before any SMS or email service is connected. Whoever counts gets nothing there that shows an amount.
- Permissions live in `access/permissions.catalog.ts`, each with a name and description. When splitting one, raise
  `PERMISSIONS_VERSION` and use `since` + `from`, so existing roles keep what they could do.
- Plans allow features, themes and 3D packs (null = all) and price the rest in `add_ons` ('feature:costs', 'theme:tower', 'scene:night'; names in `settings/extras.ts`). What a business has on top is in
  `tenant_setups.limits.extras`; billing adds it to each invoice until its plan includes it. Prices it keeps after a change are in `limits.prices`.
- `modules/support` holds support requests (business to Atlas) and `GET /notifications`, the feed behind the bell.
- `modules/billing` is what businesses pay Atlas: `billing.runner.ts` makes invoices and sends reminders every hour; payments are recorded by hand. Sums are
  done in kobo (`days.ts`). An invoice is never deleted, only cancelled; a payment is never deleted, only reversed.
- In messages people read, say "warehouse" and "notification"; code and addresses still say location and alert.
- Global ValidationPipe (whitelist, forbidNonWhitelisted, transform): every query param needs a DTO field.
- `modules/tracking` keeps positions; `arrivals.service.ts` asks TomTom for the time with traffic (one key for all of Atlas, daily cap) and falls back to a guess.
  `modules/delivery-updates` tells customers once per moment by every way that is ticked (`customerUpdatesBy`), and on the road every so many minutes where it is (`customerUpdatesEvery`, moment `where_now`: only with a fresh position,
  not while nothing changed, stopped by the customer or per delivery with `regular_off`). It also serves the public tracking page (`/track/:token`): keep private details out of it.
- `modules/processes`: versions are approved by someone other than their author; a run copies its steps, so a later change never touches it. `runs.service.ts` moves steps from the real records.
- One process for goods (`modules/processes/goods.*`): steps with `goods` ('in', 'count', 'move', 'out') are counted by one person and approved by another; the approved number is what the next step expects. Stock moves only on approval, through the
  ordinary receipts, transfers, shipments and adjustments, and `process_goods` is the book of one process (its sum always closes). Joined goods stay marked with where they came from and leave first. A draft is opened by somebody other than its author.
  `goods.view.ts` decides what one person sees: who only counts learns no number but their own until the process is closed. A new field with a number must be hidden there too (its test looks through the whole answer).
- A process without goods to count (a process run in code) is a target, a start day, a finish day and the steps of a process. `plans.service.ts` works out days, stock, materials, loads and money from recipes, stock, `day_totals` and vehicles;
  each figure says where it comes from, null means not known or not for this person, and "not enough data yet" is said, never guessed. A planned run starts by itself on its day (`syncAll`). Ready-made processes need no approval, a change to one does.
  "Goods made" finishes a step only when every planned product is there in full.
- `processes/watch.service.ts` says what the past of a process says about this one (finish, slow steps, unusual loss, next batch) and adds closed ones up for Analytics. Fixed sums, no AI; at least three earlier ones or it says there is too little.
  Amounts come only when `counting.flow` is visible to the person, and Analytics counts closed processes only, so nobody who still counts blind learns a number.
- When a second person has to agree is decided in one place, `access/approvals.ts` (`needsSecond(db, tenant, user, 'routine' | 'important')`), never in a service of its own: nobody in a business of one person; in a small team only where goods or money go
  missing (a count that differs, cash, below the price), and an owner's word is final; everything in a big one. It follows the size of the team (`teamSize`, picked when it starts, or who really signs in) until the business chooses (`approvals`).
  A count that matches closes by itself (`approved_by` null). What a driver sends is always looked at by the office. Whoever counts still never learns the expected number first.
- `modules/templates`: the words of every email and SMS. Never write them in a service: a new message gets a line in `kinds.ts` (its fields, which it can't do without, and the words it starts with) and goes out with
  `mail(db, tenantId, kind, values)` or `text(...)` from `mail.ts`. Used: the business's template, else the Atlas team's (tenant `ATLAS`, the standard), else `kinds.ts`. Values are escaped; only fields of type `html` hold HTML our code made.
  HTML people write goes through `clean.ts` (an allow-list). A link, a code and the bank account can't be left out. When words to customers change, the owners hear it. WhatsApp keeps the template Meta approved.
  Own messages (kind `free`) go out by hand or on a day (`sends.service.ts`), one job per person, never to customers who chose no messages.
- `modules/consent`: what people say yes to with a tick box (`terms`, `location`, `ai`). The Atlas team writes the words; a version is never changed, a new one is asked again, and `consents` keeps who, which version and when.
  Terms are asked of nobody until the team puts them in use. No position is taken (`assertAgreed`) and no AI key saved before the yes. Customers get news only with `partners.news_agreed_at`; updates about their own deliveries don't need it.
  Anything new that sends or keeps somebody's data for a new purpose adds its kind to `consent.words.ts`, and those words must stay true to what the code does.
- `modules/notices` tells one person something, in the app and (if asked) by email: `NoticesService.tell(tenantId, userIds, {...})`. The Atlas team is the "tenant" `ATLAS`.
- `modules/staff` (module `staff`): departments, teams, line managers, leave, out of office. One abstract controller serves `/staff` and `/platform/staff`; `@StaffCan(key?)` names the permission for both,
  and without one the service shows a person only what is theirs or their people's. Nobody decides about their own leave. Whoever takes over gets the open tasks (`tasks.passed_from_id`), never
  permissions, and what isn't finished goes back. `AwayService.tick` moves this every minute. Switching the module off hides it and deletes nothing.
- `modules/matching`: the sum is in `matching.sql.ts` and nothing of it is stored. Anything new that moves goods must be added there, or its test (random movements, the sum must close) fails and
  screens say "not explained". Always give `tenant_id` in lookups there, or big businesses wait minutes.
- `modules/custody` keeps the chain of delivery records (`chain.service.ts`: changing one later shows in `/chain/verify`) and the journey of goods (`chain-view.service.ts`). Counting by two people happens only inside a process.
- `modules/protection` has two more rules, both off at first: fixed prices and codes only to the customer's own phone. `orders/discounts.service.ts` decides about prices below `products.price`; `partners/phones.service.ts` keeps codes on the old number
  for 24 hours after a change. Loosening a rule, or doing without a code, tells the owners. `ownersOf` in `access/holders.ts` finds them.
- Receipts, transfers and adjustments are services without screens of their own: processes use them (`createIn`/`postIn`, `sendNow`/`receiveIn`, `fromCount`), and `/stock/came-in` and `/stock/put-right` for a business without processes.
- Recipes (`modules/production/recipes.service.ts`): versions, approved by somebody else where everything needs that (an owner may approve their own); one in use and one waiting per product. Production takes the materials out of stock (`consumption`, the
  batch that expires first goes first) in the same transaction as the goods made. Use outside the recipe's allowance needs a reason and is told. Recipes are trade secrets: no export, and who only records production gets amounts for one run (`GET /recipes/needs/:productId`).
- `modules/invoices` (module `invoices`) is what customers owe the business; `modules/billing` is what businesses owe Atlas. An invoice takes prices from the order (locked, so nothing is invoiced twice), keeps what the goods cost
  (`unit_cost`), and is only cancelled; a payment covers the oldest invoices first and is only reversed (owners are told, also when the bank account changes). `toInvoice` finds what was delivered and never invoiced.
  Deliveries are charged by `deliveries.ts`: price plus waiting, less what is on invoices that count, never what was paid at the door (`fee_from`). Whatever changes a delivery's price, payer or customer asks `assertInvoiceFits` first.
  `sending.service.ts` sends the invoice, a reminder or a receipt while somebody waits, says for each way if it went, and serves the customer's page (`/invoice-page/:token`): nothing about staff, costs or other invoices in it.
- Cost prices (`inventory/cost-prices.ts`): `products.cost_price` is a moving average, changed in the same transaction that brings goods in or takes a receipt back. Anything new that brings in stock at a cost calls `cameInAt`.
- Rented trucks: plate, driver and phone are on the shipment (`truck_*`); another driver never keeps the first one's number or link. `followers.service.ts` is for the user who goes along (`followed_by`): their phone stands in
  while the driver's is silent, and `watch` (every minute) tells the office once per silence (`lostSignalHours`) and when both phones are far apart at the same moment. A web page only sends while it is open: say so, never call it live when it isn't.
- `modules/routes`: one vehicle, one day, many shipments (`shipments.route_id`, `route_stop`). `planner.ts` finds the order (exact up to ten stops), never AI. Times come from TomTom (`TrafficService`, the one place that asks it),
  else from `road_speeds`, else from the distance; `source` says which, and screens must show it. How far along a route is comes from its shipments, never stored. `assertFree` lets one crew carry a whole route.
- `modules/road` is what happens on the way: `road_events` holds visits (zones, warehouses, the customer), long stops, detours, "will be late", and what the driver reports. One row is one thing with a start and an end; the numbers come from it
  later (waiting time, profit), so never write such a thing elsewhere. `watch` runs every minute. The driver is asked first (`ask`, only while their page is open), the office hears it only without an answer. An SOS stays until somebody handles it.
- `modules/trips` is what hangs on one trip, a shipment or a whole route (`ON_TRIP` in `leave.ts` finds the rows of both): safety check, seal, odometer, trip money with receipts, fuel, waiting, profit, driver score, loads for the way back.
  Everything that leaves goes through `dispatchIn`, which asks `assertMayLeave`. A driver's receipt becomes a delivery cost when the office counts it (one the office wrote, at once, unless everything needs a second person), and is undone only there. The driver's part is on their link and goes on three days after the
  delivery. Fuel, profit and score say what is missing instead of guessing. What is wrong before leaving (`check_failed`, `not_ready`) or on arrival (`seal_broken`) is a `road_events` row, so it shows in "Needs attention".
- `modules/waybills` (module `waybills`, only for Haulage): one waybill per shipment (made by itself when it leaves), papers that must be on board, checkpoints (`watch` ticks those with a place), and two people counting (`countTwice`, off at first).
  What it asks at the gate is in `leaving.ts`, called from `dispatchIn` and `deliverIn`. Two newest counts of different people that are the same settle the loading, and that is what was loaded; nobody learns another's number before (`countsBlind` hides it on the driver's link too).
  At the customer the receiver's word stands and a difference becomes a `count_diff` on the road list: never keep a customer waiting for it. Customers see only checkpoints it has passed.
- "Are you ready?" (`delivery-updates`, moment `ready`) asks the customer the day before, on their tracking page; another day or address clears the old answer. `warnings/evening.service.ts` sends the owners the day in short.
- `modules/messages`: people write to a customer or to colleagues. `sent_messages` keeps each one; the trip shown with it never holds an amount (blind counting). Ready messages: `ready.ts`, over it the Atlas team's words, over it the business's.
- A direct shipment (`source_type = 'direct'`, `POST /deliveries`) has no order, transfer or stock, and its lines have `description` instead of `product_id`: LEFT JOIN products. Several may share one
  driver and vehicle; the crew is free only after the last one (`freeCrew`).
- Saving data to a file has its own permission (`….export`), separate from seeing it, and each export is recorded in the audit log.
- `modules/exports` saves any list: add it to `export-kinds.ts`. Private details (phones, emails, licence numbers, prices…) are hidden from whoever lacks `private.*` by field name in
  `access/private-details.ts`: a new private field gets a line in FIELDS, and a search must skip fields in `user.hidden`.
- `platform-activity.service.ts` turns audit entries into words; a new action gets its sentence in `activity-words.ts`.
- Work outside a request goes through `common/jobs` (Postgres, no other server): `jobs.add(kind, payload, { manager })` for something to do once, with retries, and `jobs.every(name, ms, fn)` for what repeats.
  Never a `setInterval`, and never work left running after the answer. A job can run twice (a server may stop just before it notes the end), so a handler must cope; `GiveUp` when trying again can't help.
  No sign-in link or code in a payload. Emails nobody waits for: `MessagingService.emailLater`.
- Calls to other services go through `integrations/provider-call.ts`: tried again only when the service surely did nothing (`ProviderBusy`), never after a timeout, so nobody gets a message twice.
- `modules/facts` is the permanent store behind analytics, forecasts and plans: `day_totals` (a new feature adds its source in `facts.sources.ts`, its past comes along), `trip_facts`, and `road_speeds`
  (speed per square km, month, weekday, hour). Only real records are the truth; the store is worked out from them every ten minutes. Never mix businesses in it.
- `modules/analytics` reads only the facts store. Every figure is named once in `measures.ts`, with what somebody must be allowed to see for it: screens, files, forecasts and the assistant ask by that name, and a figure
  somebody may not see is never worked out for them. `forecast.ts` tries simple ways on past weeks, uses the closest and says how far off it was; with too little past it says so. `insights.service.ts` holds fixed rules
  (no AI): each sentence has its reason, stays silent on too little, and never blames a person.
  Ask Atlas reads the same figures, and `lookups.service.ts` for what stands right now (stock, cash with drivers, vehicles given out). A new feature with money or goods adds its fact source, its measure and, if it has a "right now", a lookup: what isn't there, the AI doesn't know.
- Caching: rights, settings and features are asked once per GET request (`oncePerRequest`), never kept longer, so a change counts on the next click. Don't change what it returns.
- Security: `common/environment.ts` refuses to start live with weak secrets; browsers may call only from `WEB_APP_URL`; request limits count per person (`FairThrottlerGuard`). Mask addresses and phones in logs.
- Numbers come from `SequencesService.next`; important actions go to `audit.record(...)`.
- `StockService` is the only writer of the stock ledger.
- Database specs use real Postgres through `openTestDb('atlas_test_<name>', entities)` with services
  constructed by hand.
- Businesses are configurable (modules on/off, settings, branding, themes). Never hard-code one business.
- Business models (`MODELS` in `settings/catalog.ts`, `tenant_setups.models`, as many in a pack as fit; their features add up): a kind of business inside a pack, e.g. Dispatch or Haulage, with its flow. What is always on, what is its own (`own`: one kind in a pack only, a test holds this)
  and what every kind there can tick (`SHARED`); ticks are kept in `tenant_setups.features`. A pack without a model gets its usual list. A new kind of business is a new entry there, never a special case in a service.
  The Atlas team changes a kind's name, words and first ticks (`PATCH /platform/models/:key`, kept in `sector_packs.kinds` as what differs): read names and ticks through `kindsNow` (`settings/kinds.ts`), never straight from `MODELS`.
- A pack never holds another pack's features: `allowedIn(packs)` is refused everywhere else (`OTHER_PACK`) and cleaned at every start (`packsApart`). Analytics, staff and the shared ones are the only features in more than one place.
- `platform/pack-requests.service.ts`: a business asks for another pack, or another kind of business in a pack it has, the Atlas team approves with a price or refuses. An approved pack is an extra (`pack:logistics` in `limits.extras`; another kind is `kind:haulage`, with its own price): billed while the business has the pack, and not held back by its plan.
  Its starter roles are added, existing ones aren't touched.
- Every module works alone. `shipments` needs no `fleet`: `POST /orders/:id/send` and `rider` on `POST /deliveries` take whoever carries it as a name with a phone or email. `@RequireModule('a', 'b')` means either is enough, and `/auth/me/permissions` leaves out those of modules that are off.
- Stock changed by one person in one step (`/stock/came-in`, `/stock/put-right`, `/orders/:id/hand-over`) is refused where processes are on: there one counts and another approves.
- A vehicle is assigned to one driver, and a driver has one vehicle (`vehicles.assigned_driver_id`, `POST /vehicles/:id/driver`, read with `withAssigned`). That is the standing arrangement; a trip can still go to anybody.
- `modules/hires` (module `hires`) is a vehicle given out for money, to a paying driver or a client. `hire_charges` holds one row per payment day, written when it comes (`tick`) or when somebody pays ahead; money is owed from that day on. The oldest is paid first; a payment is only
  taken back and a day only let off (`hires.forgive`), and the owners are told. `vehicles/given-out.ts` keeps others from retiring the vehicle, letting the driver go or giving it to another driver meanwhile. It is not in invoices; the facts store has it (`hires`, `hire_payments`).
- `modules/passengers` (module `passengers`, only for the kind Passenger transport company) is people, not goods: terminals, bus routes with a fare (`bus_lines`), trips and tickets. A seat is held by the database (`one_person_per_seat`), never only by a check in code.
  A trip goes scheduled, boarding, departed, arrived. Nobody gets on without having paid, and whoever isn't ticked when the bus leaves has missed it. Bus and driver are free only when it arrived; `assertAssignable` decides about papers. Cancelling a paid ticket needs `passengers.refund` and says who paid back.
  Ticket money hangs on who took it (`paid_to`, `refunded_by`): whoever only sells sees their own line. `/bus-ticket/:token` is the passenger's page: their own seat and the first name of the driver, never other passengers. It is not in shipments or cash; the facts store has it.
  The driver's link (`driver-link.service.ts`, `/bus-driver/:token`, only its hash is kept) works for one trip and one driver, by the same rules as the office (`By` with `userId: null`). Positions only between leaving and arriving, after a yes to `bus_location`, and on a ticket only for who is on the bus.
  In tracking and `road_events`, `shipment_id` holds the trip's id for a bus; the map says `trip` beside `shipment`, and `reportBus`/`handleBus` in `modules/road` are for problems with passengers on board.
- `modules/cash` (module `cash`) is money collected at the door on direct deliveries. `cash_collections` has one row per delivery, written in the same transaction that delivers it (`collectAtDoor`; without `paid` nothing is delivered). `fee_from` says who pays the price.
  Cash goes driver, hand-over, office: two people count (`cash_handovers`), the second blind, and different counts close nothing. What is missing stays with whoever carried it; the client is still owed everything. A transfer counts only once somebody saw it in the bank. A client is paid only what is in the office.
  Anything taken back, corrected or let off is told to the owners. A price `fee_from` 'client' is not collected here: invoices to clients take it, once.
- `vehicles/on-the-road.ts` (`withNow`) says who is out now with which vehicle and for whom, from the shipments on the road; never stored.
- Three sector packs (`PACKS` in `settings/catalog.ts`): Logistics, Supply chain, and Analytics on top of either (never alone). A new feature gets its module key, goes in the pack it belongs to, and never leans on a
  module of another pack without checking that it is on. Staff is in no pack's usual list, but every kind can tick it.
- `modules/assistant` (Ask Atlas, module `assistant`, Analytics pack): the AI chooses lookups (`lookups.service.ts`) and words the answer; every number in it must be in what was looked up (`numbers.ts`), else only the tables are
  shown. Lookups use the asker's own rights, modules and branches, and never return phones, emails or addresses.
- `modules/warnings` (module `warnings`, every pack): fixed rules, no AI. Each warning has an `area` (logistics, supply_chain, business) and shows only while that pack is on; those of the first two never point to an
  Analytics screen. A warning is hidden from the person it is about.
- `routes/suggest.ts` groups waiting deliveries into routes with fixed arithmetic; a person accepts or changes each one.
