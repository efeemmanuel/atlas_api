# Atlas API: rules for every session

Project Atlas: software for dispatch companies in Nigeria (about 5 to 50 riders), many businesses in one system. "Know who has your goods and who has
your money, even when the network is bad." NestJS 11, TypeORM 0.3, Postgres, JWT, Swagger. The web app is the separate repo `efeemmanuel/atlas-frontend`.

Atlas does one thing: deliveries. No stock, orders, production, haulage, passengers or sector packs: they were taken out on purpose
(the full version is kept on `feature/bus-driver-link`). Don't bring them back without asking the owner.
Two kinds of business (`delivers` in Settings, chosen at sign-up): `others` delivers for clients; `own` is a shop with its own riders, without clients: `OWN_GOODS` says what follows,
a delivery with a client is refused, and money without a client is all the business's own (`share`). It changes only while nothing is open (`stillOpen`).
Its customers are the receivers, known by phone from earlier deliveries (`ShipmentsService.before`), never a table of their own; Ask Atlas and the templates say "customer" there.

Words: the **client** (seller) sends goods and pays us; the **receiver** gets them; the **rider** is the driver of any vehicle. In code a client is a `partner`, a delivery a `shipment`.

## How to work
- Keep it simple: use built-in Nest packages (ConfigModule/ConfigService, class-validator DTOs,
  built-in exceptions). No new packages or abstractions without asking the owner first.
- Errors are built-in Nest exceptions with `{ code, message }`; one `<module>.errors.ts` per module.
- Plain, short replies. Never fewer checks: `npx tsc --noEmit -p tsconfig.json`, the changed module's
  specs, then the full `npx jest` once before pushing. Say honestly what was and wasn't tested.
- Branches: `dev` is the test line, `main` is production only. Start every feature or fix branch from the latest `dev` and open pull requests against `dev`.
  Never push, merge or open a pull request to `main`: `dev` moves there only when the owner says it is ready for production. No Claude/AI attribution in commits or PRs.
- Test data uses human names only. Never commit `.env` or secrets (only `.env.example`).
- Tables change only through migrations (`infrastructure/database/migrations`), run when Atlas starts. An entity changed: `npm run migration:generate -- src/infrastructure/database/migrations/<WhatChanges>`, read what it does, and never edit one that was already merged.
  It must keep what is in the tables (a rename is written by hand; a new required column needs a default). Entities live in `*.entity.ts` files only. `migrations.db.spec.ts` fails when a step is missing.

## Patterns
- Every table is per tenant (`tenant_id`); never return or change another tenant's rows. Never hard-code one business.
- Guards in order: Throttler, JwtAuthGuard, PermissionGuard (`@RequirePermission`). Branch scope: `AccessService.requireScope(user, perm)` gives 'all' or branch ids.
- Permissions live in `access/permissions.catalog.ts`: 27, kept short on purpose. A new button joins one of them; a new permission only when the owner asks. When the list changes, raise `PERMISSIONS_VERSION` and name the older ones in `was`, its own older self too (with `since`).
  A role gets a joined one only when it had every part (`access/role-upgrade.ts`); a role that had some is never given more by itself: it waits on the role until somebody chooses on Users and access. Uploading files and asking for support need none. A new business starts with ready-made roles (`access/starter-roles.ts`).
- `modules/platform` is for the people who run Atlas: own table, sign-in and tokens (`@Platform()` routes). They bring businesses in, set plans and limits, and suspend.
  Every platform route names what it needs with `@PlatformCan('plans.manage')`. Inside a business (x-atlas-tenant header) their roles let them only look, or change things too.
  A user id in a record may be a platform admin's: join `platform_admins` where names are shown.
- `modules/sign-up`: a company joins by itself. Nothing of it exists before the right 6-digit code from its email; `PlatformTenantsService.make` then makes it, the same as one the team brings in.
  An email that already has an account gets another message and the same answer on the page. The team decides whether it is open, approves first (`sign_ups` waits) and what plan it starts with. When the trial ends the team is told once; nothing locks.
- `auth/second-step.service.ts`: after the password a code, by email or from an authenticator app, for owners and whoever holds one of `SECOND_STEP_FOR` (a new permission about money or access joins that list), or everybody (`codeForAll`). A wrong code counts as a wrong password; asking for one doesn't.
  Every sign-in belongs to a `known_devices` row, remembered 30 days when they say so; without the row it is over at once. An invitation or a sign-up already proved the email. Never put a sign-in code in a job, a log (live) or an answer.
- `settings/form-fields.ts` has the fields of forms the Atlas team can set to off, optional or required per kind of business (`form_rules`); a new one gets a line there, and `assertFields` refuses what is missing. A rider without a licence may go; one with an expired licence never.
- A plan is a price and three limits (people, branches, AI questions a month); one business can differ (`tenant_setups.limits`).
- `modules/billing` is what businesses pay Atlas; `modules/invoices` is what clients owe the business. Sums are done in kobo (`billing/days.ts`). An invoice is only cancelled, a payment only reversed, never deleted.
- Global ValidationPipe (whitelist, forbidNonWhitelisted, transform): every query param needs a DTO field.
- Work outside a request goes through `common/jobs` (Postgres, no other server): `jobs.add(kind, payload, { manager })` for something to do once, with retries, and `jobs.every(name, ms, fn)` for what repeats.
  Never a `setInterval`, and never work left running after the answer. A job can run twice, so a handler must cope; `GiveUp` when trying again can't help.
  No sign-in link or code in a payload. Emails nobody waits for: `MessagingService.emailLater`.
- Backups (`src/backup`, `GO-LIVE.md`): `pg_dump` locked by `gpg`, no encryption of our own. A new secret that must survive a lost server goes on the list in `GO-LIVE.md`. `BackupWatch` tells the team when there is none of the last day.
- A business keeps years of deliveries. A question over `shipments` or its records names `tenant_id` first and only reads what is open or of the day asked for; `shipment_events`, `road_events`, `custody_records` are found by `(tenant_id, shipment_id)`, so `shipment_id` alone reads the whole table.
  `common/slow-queries.ts` logs whatever takes longer than `SLOW_QUERY_MS`, never with values.
- Calls to other services go through `integrations/provider-call.ts`: tried again only when the service surely did nothing (`ProviderBusy`), never after a timeout, so nobody gets a message twice.
- Caching: rights and settings are asked once per GET request (`oncePerRequest`), never kept longer, so a change counts on the next click. Don't change what it returns.
- The key in a link without a sign-in never stands readable in a table: `common/link-key.ts` gives a hash to find it by and the key locked with `INTEGRATIONS_KEY`, so the office can send the same link again. A new kind of link does the same.
- Security: `common/environment.ts` refuses to start live with weak secrets; browsers may call only from `WEB_APP_URL`; request limits count per person (`FairThrottlerGuard`). Mask addresses and phones in logs.
- Tries at a password are taken before it is looked at, in one step in the database (`auth/tries.ts`), so many at the same moment can't pass the limit. A sign-in carries `pw`, a mark of the password: a new password ends every older one at once.
  `BadValueFilter` answers 400 for what the database can't save. An Excel file goes through `assertUnpacksSmall` before anything reads it. Live, `DB_SSL` must be `true`, or `private` on a closed network.
- A business has its own logo and colour everywhere (`signInLook` for the pages before sign-in: name, logo, colour, nothing else). A logo is a small PNG in `business_logos`; `logo_url` is its address on Atlas, and emails put the web address in front.
- What a business can do without is a switch in Settings (`SWITCHES` in `organisation-settings.entity.ts`): `@NeedsSwitch('…')` refuses the routes, and nothing we send links to a page that is off. A new one gets its default there and, for businesses that exist, in a migration.
  Cash at the door goes off only when `cash/still-open.ts` finds nothing. Always on: SOS, the record of who did what, telling owners about changed money or a missing code.
- Numbers come from `SequencesService.next`; important actions go to `audit.record(...)`; a new action gets its sentence in `platform/activity-words.ts`.
- Database specs use real Postgres through `openTestDb('atlas_test_<name>', entities)` with services constructed by hand. TypeScript can't see mistakes inside SQL text: run what you change.

## Deliveries
- Who is told: dispatch company, client, the client's own customer. Everything about a delivery goes to the client unless the business turned on `tellReceivers`: read it with `toldTo` (`delivery-updates/told-to.ts`), never assume it. A client gets the code when the rider sets off,
  in a message that always goes; the code is added while sending and never kept in `customer_messages`.
- `modules/shipments`: a delivery has a client, a receiver, a place, items in words, a price (`charge`) and who pays it (`feeFrom`). Several can share one rider and vehicle; the crew is free only after the last one (`freeCrew`).
  Everything that leaves goes through `dispatchIn`. A rider on record is a driver; somebody outside is a name with a phone or email (`rider`).
- `modules/pod` is proof of delivery and the rider's link (no sign-in). The receiver's code is worked out (`pod/code.ts`), never stored: only the page of whoever is told (`toldTo`: the client, or the receiver) and a message to them may say it. Never the rider or the office.
  It has its own key (`DELIVERY_CODE_KEY`; live Atlas doesn't start without it). Five wrong codes on a delivery, over all its links, end the code for good: nothing gives new tries, the owners hear it, and only a photo with the place (or the office) finishes it.
  Without it the rider takes a photo, the owners hear it, and a `no_code` in `road_events` (with where the rider stood) waits in "Needs attention" until somebody handles it; the evening summary names it. A visit without a delivery is a `failed_visits` row; a receiver who says nobody came is `never_came` in "Needs attention". `rider_pages` is a rider's own page, on one phone only (`rider-phone.guard.ts`: the first where they say it is theirs; another one asks and `shipments.dispatch` lets it in; opening alone never claims it): `<page token>.<delivery id>` opens one delivery there as a delivery link.
  What a phone kept without network comes with `ref` (sent twice, counts once) and `ago` (`whenItWas`); a code that is wrong then, with a photo, is `wrong_code` and told, not refused. `modules/custody` keeps the chain of records (`chain.service.ts`: changing one later shows in `/chain/verify`).
- `modules/cash` is money collected at the door. `cash_collections` has one row per delivery, written in the same transaction that delivers it (`collectAtDoor`; without `paid` nothing is delivered).
  Cash goes rider, hand-over, office: two people count (`cash_handovers`), the second blind (null means hidden, not 0), and different counts close nothing. What is missing stays with whoever carried it; the client is still owed everything.
  A transfer counts only once somebody saw it in the bank. A client is paid only what is in the office. Anything taken back, corrected or let off is told to the owners.
- `modules/rider-pay`: what riders earn for a delivery, an amount or a percentage of its price. `earn()` writes the row in the transaction that delivers; the amount is worked out (`EARNED`) until it is paid, so a price added later counts.
  Cash a rider holds is never set off against their pay. Seen only with `cash.payout`. Salaries stay outside Atlas.
- `modules/day/close.ts` counts what is still open. The "Close the day" page and the evening summary both use it, so they can never say different things.
- Clients' invoices charge deliveries through `invoices/deliveries.ts`: price plus waiting, less what is on invoices that count, never what was paid at the door. Whatever changes a delivery's price, payer or client asks `assertInvoiceFits` first.
- `modules/client-links` is a client's own page (`/client-page/:token`). `client_days` is the address that goes out: one a day, open for 24 hours. After that `client-access.ts` asks for their phone number and a code (`client_sessions`); money, earlier days and files only then.
  `closed_at` cuts a client off, and messages never open the page again by themselves. `client-steps.ts` says what happened, without blaming a rider. What they send is a `delivery_requests` row, never a delivery, until the office accepts it with a price. A fee "paid already" is never billed again.
- When a second person has to agree is decided in one place, `access/approvals.ts`, never in a service of its own. It follows the size of the team until the business chooses.
- `modules/routes`: one vehicle, one day, many deliveries. `planner.ts` finds the order (exact up to ten stops), never AI; `suggest.ts` groups waiting deliveries, a person accepts. It starts at a branch (its place on the map).
  Times come from TomTom (`TrafficService`, the one place that asks it) or a guess from the distance; `source` says which, and screens must show it.
- Whoever waits (client, receiver, a shop's customer) sees the rider on a map only when nothing on the trip comes before theirs (`NEXT` in `tracking/crew.ts`), and only while `riderOnMap` is on: a moving pin also shows where the others live. The time always shows.
- A rider from outside also carries goods of others that Atlas doesn't know. Until they press "I'm going there now" on their link (`going_there_at`, `OTHERS_FIRST`) other stops may come first: no map, no exact time.
- `modules/tracking` keeps positions; `modules/road` is what happens on the way: `road_events` holds visits, long stops, detours, "will be late" and what the rider reports. One row is one thing with a start and an end. The rider is asked first,
  the office hears it only without an answer. An SOS stays until somebody handles it. A web page only sends a position while it is open: say so, never call it live when it isn't.
- `modules/delivery-updates` tells the client (or the receiver) once per moment by every way that is ticked, and serves the public tracking page (`/track/:token`): first name of the rider only, never prices of others, staff or other receivers.
- A business can tell them from its own WhatsApp (`/receivers/to-tell`, `tracking_links.told_at`): the words are the template `sms.client_page` (one message per client) or `sms.tracking`. `told_at` means somebody pressed the button, not that it arrived. Never the code itself in those words.
- Late is one rule, `isLate` and `dueAt` in `shipments/late.ts`: past the last hour the business takes deliveries (Settings) on the last promised day, and not delivered. Every list, count, map and message uses it.
- "Needs you now" on the dashboard (`needs` in `dashboard.service.ts`) is counted when asked: late, SOS, what waits on the road, missing cash. Notifications are only made once an hour, so never use them for what is true right now.
- `shipments/holder.ts` says who has the goods and the money of a delivery now, worked out, never stored.
- `tracking/arrivals.service.ts`: every minute, the order and the time of what a rider has with them: the shortest trip from where the phone is (`dropOrder`), never AI. `stops_before` says how many come first; null or `heard` false: say it is a guess.
- The receiver, or the client for them, answers "will somebody be there" on their page, also on the road (`CUSTOMER_ANSWERS`); the rider and the office see it. `tracking_links.share_token` is the page for whoever the client sends it to: one delivery, never the code, never a question, and once it ended only how.
- `tracking/recent.ts`: the last stretch somebody drove (90 seconds, with a time for each corner), kept with their position and sent as `recent` wherever a position goes to a map. It follows the planned road; without one it is a straight line, and after a silence it starts again.
- `tracking/replay.service.ts` is one rider's day looked back at (30 days). It says only what is known: after 10 minutes without a place nothing is joined, and the gap says why. `vehicle_trail.driver_id` is whose phone it was, because a delivery can go to somebody else later. The words of the stops are written there, never on the screen.
- A place where a delivery was handed over with the code is remembered for that address (`learnFromDoor`), without the rider's name. `riders.best` suggests who should carry it and says why; a person picks.
- A vehicle is given to one rider, and a rider has one vehicle (`vehicles.assigned_driver_id`). That is the standing arrangement; a trip can still go to anybody. `vehicles/on-the-road.ts` says who is out now, never stored.
- `riders.best`: how far somebody is, is measured to the pickup, from the newest place of today: their phone, else their last delivery, else their branch, and it always says which. Without the address on the map (`missing`) it names nobody.

## AI
- `modules/integrations` holds the AI service like any other: the business picks one from `providers.ts` and types the model and key; `.env` (`AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY`) is the fallback for all.
  Never hard-code a service or a model in a feature: ask with `AiService.ask`. One that speaks "chat completions" is one line in `providers.ts`.
- `modules/assistant` (Ask Atlas): the AI chooses from `lookups.service.ts`, Atlas counts with the asker's rights and branches, the AI words it, and `numbers.ts` throws away words with a figure that isn't in the tables. It changes nothing, and accuses nobody.
  A lookup never holds a phone, email, street, code or free note. Without an AI the ready-made questions still answer. `assistant_use` counts a month's questions against the plan (`maxQuestions`).
- `reading.service.ts` reads a message into deliveries and turns a voice note into words (kind `speech`, `shipments.manage`; not for questions). What the AI says is checked against the text; a person saves it. Nothing goes out before the yes (`AiGate`).
- `day/morning.service.ts` is the owners' morning message: counts, no AI. Ask Atlas shows the same lines.

## Words, messages and private details
- `modules/templates`: the words of every email and SMS. Never write them in a service: a new message gets a line in `kinds.ts` and goes out with `mail(...)` or `text(...)` from `mail.ts`.
  Used: the business's template, else the Atlas team's (tenant `ATLAS`), else `kinds.ts`. HTML people write goes through `clean.ts`. When words to customers change, the owners hear it.
- `modules/consent`: what people say yes to with a tick box (`terms`, `location`, `ai`, `orders`, `voice`). A version is never changed, a new one is asked again. No position is taken (`assertAgreed`) before the yes.
  Anything new that sends or keeps somebody's data for a new purpose adds its kind to `consent.words.ts`, and those words must stay true to what the code does.
- `modules/notices` tells one person something, in the app and (if asked) by email. `ownersOf` in `access/holders.ts` finds the owners.
- Private details (phones, emails, licence numbers, prices) are hidden from whoever lacks `private.*` by field name in `access/private-details.ts`: a new private field gets a line in FIELDS, and a search must skip fields in `user.hidden`.
- `modules/exports` saves any list: add it to `export-kinds.ts`. Saving to a file has its own permission (`lists.export`) and is recorded.
- In messages people read, say "delivery", "client" and "notification"; code and addresses still say shipment, partner and alert.
