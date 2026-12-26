# Database changes: passenger transport

Four new tables, nothing changed in the old ones:

- `terminals`: where buses leave and arrive. One name per business.
- `bus_lines`: from one terminal to another, with the fare and how long it takes. One per direction.
- `bus_trips`: one bus on one day.
- `bus_tickets`: one passenger on one seat. The index `one_person_per_seat` (`trip_id, seat`, only where `status <> 'cancelled'`) keeps two people off one seat: a hand-written migration must have it.

By themselves at the first start: the permission list goes to version 23 (`passengers.…`), and businesses of this kind get the roles Ticket office and Terminal manager when they are created.
Businesses that are not "Passenger transport company" notice nothing.
