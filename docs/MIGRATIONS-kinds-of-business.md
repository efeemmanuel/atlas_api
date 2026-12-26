# Database changes: kinds of business

- `sector_packs`: new column `kinds jsonb NOT NULL DEFAULT '{}'` (what the Atlas team changed about each kind: name, description, first ticks).

Nothing to do by hand. Names changed in the code only: Dispatch company, Haulage company, Manufacturer, Business with its own delivery. The keys in the data stay the same.
