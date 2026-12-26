/** The lists that can be saved to a file: what each needs, and its columns. The filters are those of the list itself. */
import { ListDriversQuery } from '../drivers/dto/driver.dto';
import { ListEmployeesQuery } from '../employees/dto/employee.dto';
import { ListRoutesQuery } from '../routes/routes.dto';
import { ListInvoicesQuery } from '../invoices/invoices.dto';
import { ListPartnersQuery } from '../partners/dto/partner.dto';
import { ListShipmentsQuery } from '../shipments/dto/shipment.dto';
import { ListVehiclesQuery } from '../vehicles/dto/vehicle.dto';
import { ListCollectionsQuery } from '../cash/cash.dto';

export const EXPORTS = ['customers', 'shipments', 'drivers', 'vehicles', 'employees', 'invoices', 'cash', 'routes'] as const;
export type ExportName = (typeof EXPORTS)[number];

type Row = Record<string, any>;
/** Names of the records a list points at, e.g. name('partners', row.customerPartnerId). */
export type NameOf = (table: NameTable, id: string | null) => string;
export type NameTable = 'partners' | 'branches' | 'drivers' | 'vehicles';
type Cell = string | number | null | undefined;
export interface Column { heading: string; value: (row: Row, name: NameOf) => Cell; number?: boolean; /** Left out of the file when this field is hidden from the person. */ hideable?: string }

export interface ExportKind {
  title: string;
  /** Its "<area>.view" is needed, and `lists.export`. */
  area: string;
  query: new () => object;
  /** Which records its rows point at, by field. */
  names?: Partial<Record<NameTable, string[]>>;
  columns: Column[];
}

const text = (heading: string, value: string | ((r: Row, n: NameOf) => Cell)): Column => ({ heading, value: typeof value === 'string' ? (r) => r[value] : value });
const number = (heading: string, key: string): Column => ({ heading, value: (r) => r[key], number: true });
const secret = (heading: string, key: string): Column => ({ ...number(heading, key), hideable: key });
const day = (heading: string, key: string) => text(heading, (r) => (r[key] ? (r[key] instanceof Date ? r[key].toISOString() : String(r[key])).slice(0, 10) : ''));
const words = (v: unknown) => (v === 'on_trip' ? 'On the road' : typeof v === 'string' ? v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');
const status = (heading = 'Status', key = 'status') => text(heading, (r) => words(r[key]));
/** Said as on the screens. */
const DELIVERY: Record<string, string> = { draft: 'Waiting', assigned: 'Has a rider', ready: 'Ready to go', dispatched: 'On the road', in_transit: 'On the road', delivery_failed: 'Not delivered', returned: 'Brought back' };
const place = (a: Row | null) => (a ? [a.line1, a.line2, a.city, a.state].filter(Boolean).join(', ') : '');

const partner: Pick<ExportKind, 'area' | 'query' | 'names' | 'columns'> = {
  area: 'partners', query: ListPartnersQuery, names: { branches: ['branchId'] },
  columns: [text('Code', 'code'), text('Name', 'name'), text('Contact person', 'contactPerson'), text('Phone', 'phone'), text('Email', 'email'), text('Tax number', 'taxId'), text('Branch', (r, n) => n('branches', r.branchId)), status(), day('Added', 'createdAt')],
};

export const KINDS: Record<ExportName, ExportKind> = {
  customers: { ...partner, title: 'Clients' },
  cash: {
    title: 'Cash on delivery', area: 'cash', query: ListCollectionsQuery, names: { branches: ['branchId'] },
    columns: [text('Delivery', 'shipment'), text('Receiver', 'receiver'), text('Branch', (r, n) => n('branches', r.branchId)), text('Rider', 'who'), text('Client', 'client'), day('Collected on', 'at'), number('To collect', 'expected'), number('Collected', 'collected'), status('How', 'method'), text('Note', 'note'),
      number('Kept for the delivery', 'feeKept'), number('For the client', 'forClient'), status('With', 'status'), text('Given in as', 'handover'), text('Paid to the client as', 'payout')],
  },
  invoices: {
    title: 'Invoices', area: 'invoices', query: ListInvoicesQuery, names: { branches: ['branchId'] },
    columns: [text('Number', 'number'), day('Date', 'issuedOn'), day('Pay by', 'dueOn'), text('Client', 'customer'), text('Branch', (r, n) => n('branches', r.branchId)), text('Status', (r) => (r.overdue ? 'Overdue' : words(r.status))), secret('Total', 'total'), number('Paid', 'paid'), number('Left', 'left'), text('Currency', 'currency')],
  },
  shipments: {
    title: 'Deliveries', area: 'shipments', query: ListShipmentsQuery, names: { branches: ['branchId'], drivers: ['driverId'], vehicles: ['vehicleId'] },
    columns: [text('Number', 'number'), text('Branch', (r, n) => n('branches', r.branchId)), text('Status', (r) => DELIVERY[r.status] ?? words(r.status)), text('Receiver', 'receiverName'), text('Receiver phone', 'receiverPhone'), text('Deliver to', (r) => place(r.destinationAddress)), text('Rider', (r, n) => n('drivers', r.driverId)), text('Vehicle', (r, n) => n('vehicles', r.vehicleId)), text('Transport company', 'providerName'), text('Outside vehicle', 'truckPlate'), text('Outside rider', 'truckDriver'), day('Deliver by', 'expectedDeliveryTo'), day('Dispatched', 'dispatchedAt'), day('Delivered', 'deliveredAt'), text('On time', (r) => (r.onTime == null ? '' : r.onTime ? 'Yes' : 'No'))],
  },
  routes: {
    title: 'Routes', area: 'shipments', query: ListRoutesQuery, names: { branches: ['branchId'], drivers: ['driverId'], vehicles: ['vehicleId'] },
    columns: [text('Number', 'number'), day('Day', 'day'), text('From', 'start'), text('Branch', (r, n) => n('branches', r.branchId)), text('Rider', (r, n) => n('drivers', r.driverId)), text('Vehicle', (r, n) => n('vehicles', r.vehicleId)), status(), number('Deliveries', 'shipments'), number('Delivered', 'delivered'), number('Failed', 'failed'), number('Kilometres planned', 'km'), number('Minutes driving planned', 'minutes')],
  },
  drivers: {
    title: 'Riders', area: 'fleet', query: ListDriversQuery, names: { branches: ['branchId'] },
    columns: [text('Code', 'code'), text('Name', 'fullName'), text('Phone', 'phone'), text('Email', 'email'), text('Licence number', 'licenceNumber'), text('Licence class', 'licenceClass'), day('Licence expires', 'licenceExpiresAt'), status('Employment', 'employmentType'), text('Branch', (r, n) => n('branches', r.branchId)), status('Availability', 'availability'), status()],
  },
  vehicles: {
    title: 'Vehicles', area: 'fleet', query: ListVehiclesQuery, names: { branches: ['branchId'], drivers: ['assignedDriverId'] },
    columns: [text('Code', 'code'), text('Registration', 'registrationNumber'), status('Type', 'type'), text('Make', 'make'), text('Model', 'model'), number('Year', 'year'), number('Capacity', 'capacity'), text('Capacity unit', 'capacityUnit'), text('Assigned to', (r, n) => n('drivers', r.assignedDriverId)), status('Ownership', 'ownership'), number('Odometer (km)', 'odometerKm'), text('Branch', (r, n) => n('branches', r.branchId)), status('Availability', 'availability'), status()],
  },
  employees: {
    title: 'Employees', area: 'employees', query: ListEmployeesQuery,
    columns: [text('Name', 'fullName'), text('Email', 'email'), text('Phone', 'phone'), status(), day('Last signed in', 'lastLoginAt'), day('Added', 'createdAt')],
  },
};
