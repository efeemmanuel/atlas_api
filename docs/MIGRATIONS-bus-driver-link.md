# Database changes: the bus driver's link

`synchronize` makes these by itself. For a database that uses migrations:

```sql
ALTER TABLE bus_trips ADD COLUMN driver_link varchar(64);
ALTER TABLE bus_trips ADD COLUMN driver_link_id uuid;
CREATE UNIQUE INDEX bus_trips_driver_link ON bus_trips (driver_link);
```

No existing row changes.

Good to know:
- `shipment_id` in `vehicle_positions`, `vehicle_trail`, `shipment_arrivals` and `road_events` can now also hold the id of a bus trip. None of them has a foreign key to `shipments`; don't add one.
- There is a new kind of agreement, `bus_location` (the words are in the code until the Atlas team changes them). Nothing to fill in.
