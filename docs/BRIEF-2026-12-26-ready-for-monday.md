# Brief: make Atlas ready to sell to dispatch companies (from 26 Dec 2026)

To the cloud session:
- Atlas is now **for dispatch logistics companies only.** The owner starts emailing dispatch companies on **Monday 28 Dec**.
- **How to work:**
  - One branch per item, from `dev`, with a PR to `dev`.
  - **Do not merge.** The local session reviews and tests each one first.
  - Two writers must never touch the same screens at the same time.
- **Before coding each item,** show the owner the plan in a few lines and wait for their OK.
- **Owner's rules:**
  - Short, plain replies.
  - Ask before adding packages.
  - Report honestly what was tested.
  - No AI attribution in commits.
  - Nothing hard-coded to one business.

## The rule above everything: chain of command
- The chain is: dispatch company (uses Atlas) → its **client** (the vendor) → the vendor's customer (the receiver).
- **Atlas never messages the receiver directly.** Everything outbound goes to the client, who passes on what they want.
- Always say **"client"** for the vendor, never "customer".

## Added 26 Dec (owner): settings, not fixed rules
- **Chain of command is a setting for each dispatch company, not a fixed rule.**
  - **Default:** everything goes through the client. The client can message their customers themselves.
  - **Switch "Tell receivers directly":** when it's on, the receiver gets the delivery code, the live tracking link and updates straight from Atlas.
  - Item 1 is built so both ways work. Read the switch, don't hard-code either.
- **Ask Atlas / AI can be switched on and off** for each dispatch company. When it's off, nothing of it shows: no floating button, no box, no morning message.
- **Most of what is built should be a setting a dispatch company can change**, without asking Atlas.
  - Examples: cash on delivery, the receiver code at the door, proof photo, rider pay, closing the day, evening summary, client page, temporary customer links, WhatsApp updates, late warnings.
  - Audit what exists today, and propose to the owner one plain **Settings** page grouped by topic, with each switch explained in one line and a sensible default. Show the list before building.
  - Reuse the existing module/feature switches where they fit.
- **The client's link opens a dashboard, not a list:**
  - Today's numbers at the top: sent, on the way, delivered, failed, cash collected for them.
  - Their orders, each with status, rider, expected time, and a "Share with my customer" button.
  - A small live map.
  - Past days, with the history and notes per step.
  - Download as Excel.

## Order of work
Item 9 first, then 1 (built with the receiver switch), 12, the Settings audit, 6, 7 and 8, then the rest.

### 9. Self sign-up in under 2 minutes
- **Owner approved (26 Dec):** email only for now (phone asked, not checked); a 14-day free trial, after which someone from Atlas makes contact and nothing locks; "approve new businesses first" off by default.
- A "Start free" page: business name, your name, phone or email, password. A code confirms the phone or email.
- Atlas creates the dispatch company with defaults: NGN, Africa/Lagos time, starter roles and a default branch. It's the same as `PlatformTenantsService.create`, minus the invitation.
- Rate limits on sign-ups. An optional platform switch to "approve new businesses".
- After sign-up, a short first-run checklist (each step can be skipped):
  1. Add a rider and vehicle.
  2. Add a client.
  3. Create a delivery.

### 1. Chain of command changes
- **Message pop-up** (`components/command/message-dialog.tsx`):
  - Rename it **"Message the client"**.
  - The choices are Client and Team member only. There's no receiver.
  - Fix the header note that says it can write to receivers.
- **Three things built today talk to receivers directly. Change each to go to the client.**
  - **Delivery code SMS:** send to the client instead, e.g. "Code for SHP-00006: 1317, share it with your customer".
  - **"Tell receivers" WhatsApp screen:** becomes "Tell the client".
  - **Asking the receiver whether the rider came:** goes to the client.
- **Show the owner the risk before building:** a slow client could hold up a delivery at the door, since the code now depends on them passing it on.
- **Client's history page (permanent):**
  - Every order with its statuses and a short note per step: "picked up 10:12", "rider delayed at Ojota", "delivered, code given". Past days too.
  - Opened with a light sign-in: phone number plus a code, no password.
  - The link the dispatch company sends for today's batch opens straight into that day's view for 48 hours, without signing in.
  - The dispatch company can cut a client off at any time.
- **Customer links (temporary):**
  - From the client's page, the client taps one order and gets a temporary link to send their customer.
  - It shows only that order: status, rider on the map and expected time.
  - It closes on delivered, failed or returned, with a final message like "Your order has been delivered at 2:14pm".
  - The dispatch company, the client and the customer can all follow the same rider at the same time.

### 6. New sign-in page
- One clean, professional design for everyone, in the restyle below.
- **This replaces the themed sign-in layouts** merged on 25 Dec (`components/auth-frame.tsx`, `/sign-in-look/:slug`, `organisation_settings.themed_sign_in`). Remove those.
- Covers login, forgot password, reset password and accept invite.

### 7. Remove Appearance completely
- Remove the Appearance page and its Admin menu entry, the themes, the 3D scene packs, brand colour and logo settings, and the sign-in look switch. Everyone gets one look.
- **Keep the rest of Admin** (Users and access, Integrations and so on). Confirm with the owner whether anything else under Admin should go.
- Remove the related code, settings columns and permissions. List any migrations.

### 8. Restyle the whole app: Apple with a touch of Google
- **Apple:** calm, lots of white space, one clear action per screen, soft corners, gentle motion, sharp type.
- **Google:** quick search everywhere, clear cards and tables, helpful empty screens, plain status colours.
- Light mode first, with a dark mode.
- **Easy to use:** a new user finds anything in seconds. Short menus, plain words.
- Show the owner 2 or 3 screens first (dashboard, deliveries, live map) before restyling everything.

### 2. Plain names everywhere
- People using Atlas are often not technical. Rename screens, buttons and messages in plain words for a dispatch company.
- "Command centre" could become "Live map" or "Today's riders". Propose a full list of renames to the owner first.

### 3. Replay rebuilt
- Today's replay on the command centre is hard to understand.
- Make it a timeline of the rider's day: a play/pause button, a speed choice, stops marked on the map and the timeline, and plain lines such as "picked up at 10:12" and "delivered at 10:40".

### 4. Uber-like map
- Vehicles **glide** between positions (animated), never jump.
- They always stay on roads, never cross buildings: use the road snapping already there.
- They turn to face their direction, with no lag. Smooth at 60 fps with 50+ vehicles.

### 10. Ask Atlas feels like AI, and is everywhere
- The Ask Atlas box on the dashboard doesn't look like AI. Give it an AI look: a spark icon, a soft gradient, and an answer that types out.
- Add a small floating Ask Atlas button at the bottom right of every screen. It opens a quick chat panel, with a link to the full Ask Atlas page (chats, charts, history).

### 11. Guide inside the app
- A guide area that teaches how to use Atlas: short steps per task (add a rider, assign a vehicle, create a delivery, close the day and so on).
- Each step can later hold a short animated video.

### 12. Suggested riders by closeness
- On the new delivery form ("Who carries it"), only show suggestions **once the address has a map point**. Until then, say "Enter the address to see who is closest".
- The ranking already exists in `shipments/riders.service.ts`: live position, extra driving, already going near, open deliveries and area history. **Use it fully:** closest and on-the-way first.
- Each card says why, in plain words: "0.8 km away", "already going to Surulere", "free now, 2.1 km".
- Today the cards show only "free now" or "2 still to do", with no distance. Find out why (the address is probably not geocoded yet) and fix it.

### 5. Last check, end to end
- One dispatch company, from sign-up to a finished delivery and the day's close, with the client's page and a customer link.
- Simulate what can't be done for real, such as riders moving or codes. `seed/sim-fleet.mjs` drives riders along roads.

## Later (do NOT build now: plan only)
- **Landing page:** separate project, later.
- **Training videos:**
  - First, one full corporate overview video: motion animation with voiceover, covering the whole journey from sign-up to email and every step and edge case, like a trainer.
  - Then short clips cut from it for each task (sign-up, add vehicles, add riders, assign a rider to a vehicle and so on), used in the in-app guide, the landing page and social media.
  - **Make it only after the owner has tested the whole system end to end.**

## Before any shared or live server
- List every migration needed. That includes everything since 24 Dec: dispatch-only removals, the new tables, and the Appearance columns removed.

## Fix (owner approved, 26 Dec): sign-in shows a company's look only from its own link
- **Plain `/login`** (and forgot password, reset password) always shows Atlas's neutral look.
- **A company's look** (name, logo, colour) comes only from its own link `/login?b=<slug>` or from an invitation.
- **Remove the "last company on this browser" memory**: `LOOK_KEPT` / `atlas.look` in `lib/appearance.ts` and its use in `components/auth-frame.tsx`. On load, clear any `atlas.look` already saved in browsers.
- In Settings → Your look, show the company's own sign-in link with a Copy button, and say: "Share this with your staff to sign in with your look."
- Small PR in atlas-frontend only (unless the API needs a change). Test: plain `/login` after Swift Riders signed in shows Atlas, and `?b=swift-riders-lagos` shows Swift Riders.
