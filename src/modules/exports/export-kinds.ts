/** The lists that can be saved to a file: what each needs, and its columns. The filters are those of the list itself. */
import { CostReportQuery } from '../costs/dto/cost.dto';
import { ListDriversQuery } from '../drivers/dto/driver.dto';
import { ListEmployeesQuery } from '../employees/dto/employee.dto';
import { ListReceiptsQuery, StockQuery } from '../inventory/dto/inventory.dto';
import { ListLocationsQuery } from '../locations/dto/location.dto';
import { ListOrdersQuery } from '../orders/dto/order.dto';
import { ListRunsQuery } from '../processes/process.dto';
import { ListRoutesQuery } from '../routes/routes.dto';
import { ListInvoicesQuery } from '../invoices/invoices.dto';
import { ListPartnersQuery } from '../partners/dto/partner.dto';
import { ListProductsQuery } from '../products/dto/product.dto';
import { ListShipmentsQuery } from '../shipments/dto/shipment.dto';
import { ListTransfersQuery } from '../transfers/dto/transfer.dto';
import { ListVehiclesQuery } from '../vehicles/dto/vehicle.dto';
import { MeasureKey } from '../analytics/measures';
import { ListCollectionsQuery } from '../cash/cash.dto';
import { ListHiresQuery } from '../hires/hires.dto';
import { AnalyticsQuery, RankQuery, TripsQuery } from '../analytics/analytics.dto';

export const EXPORTS = ['products', 'customers', 'suppliers', 'locations', 'orders', 'shipments', 'transfers', 'stock', 'goods-receipts', 'drivers', 'vehicles', 'employees', 'delivery-costs', 'invoices', 'hires', 'cash', 'routes', 'plans', 'process-counts', 'analytics', 'analytics-list', 'analytics-trips', 'analytics-processes'] as const;
export type ExportName = (typeof EXPORTS)[number];

type Row = Record<string, any>;
/** Names of the records a list points at, e.g. name('partners', row.customerPartnerId). */
export type NameOf = (table: NameTable, id: string | null) => string;
export type NameTable = 'partners' | 'branches' | 'locations' | 'drivers' | 'vehicles' | 'product_categories' | 'orders';
type Cell = string | number | null | undefined;
export interface Column { heading: string; value: (row: Row, name: NameOf) => Cell; number?: boolean; /** Left out of the file when this field is hidden from the person. */ hideable?: string }

export interface ExportKind {
  title: string;
  /** Has "<area>.export" and "<area>.view". */
  area: string;
  module?: string;
  query: new () => object;
  /** Set on top of what the screen sends. */
  fixed?: Record<string, unknown>;
  /** Which records its rows point at, by field. */
  names?: Partial<Record<NameTable, string[]>>;
  columns: Column[];
}

const text = (heading: string, value: string | ((r: Row, n: NameOf) => Cell)): Column => ({ heading, value: typeof value === 'string' ? (r) => r[value] : value });
const number = (heading: string, key: string): Column => ({ heading, value: (r) => r[key], number: true });
const secret = (heading: string, key: string): Column => ({ ...number(heading, key), hideable: key });
const day = (heading: string, key: string) => text(heading, (r) => (r[key] ? (r[key] instanceof Date ? r[key].toISOString() : String(r[key])).slice(0, 10) : ''));
const words = (v: unknown) => (typeof v === 'string' ? v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');
const status = (heading = 'Status', key = 'status') => text(heading, (r) => words(r[key]));
const yes = (heading: string, key: string) => text(heading, (r) => (r[key] ? 'Yes' : 'No'));
const place = (a: Row | null) => (a ? [a.line1, a.line2, a.city, a.state].filter(Boolean).join(', ') : '');

/** Only those the person may see end up in the file. */
const FIGURES = ([
  ['Orders', 'orders'], ['Cancelled orders', 'cancelled'], ['Units sold', 'units'], ['Order value', 'orderValue'], ['Discounts', 'discounts'], ['Invoiced', 'invoiced'], ['Paid', 'paid'], ['Cost of goods', 'goodsCost'], ['Profit on goods', 'profit'],
  ['Delivered', 'delivered'], ['Late', 'late'], ['Failed deliveries', 'failed'], ['Delivery costs', 'deliveryCosts'], ['Charged for deliveries', 'deliveryIncome'], ['Profit on deliveries', 'deliveryProfit'], ['Litres of fuel', 'fuel'], ['Hours waiting at customers', 'waitingHours'], ['Vehicle service', 'service'],
  ['Made', 'made'], ['Bought', 'bought'], ['Missing', 'missing'], ['Worth of missing', 'missingValue'], ['Lost, cost unknown', 'unvalued'], ['Damaged', 'damaged'], ['Worth of damaged', 'damagedValue'], ['Found', 'found'], ['Worth of found', 'foundValue'], ['Material above the recipe', 'extraMaterials'], ['Counts by two people', 'counts'], ['Counted differently', 'countsDiffered'],
] satisfies [string, MeasureKey][]).map(([heading, key]) => secret(heading, key));

const partner: Pick<ExportKind, 'area' | 'query' | 'names' | 'columns'> = {
  area: 'partners', query: ListPartnersQuery, names: { branches: ['branchId'] },
  columns: [text('Code', 'code'), text('Name', 'name'), text('Contact person', 'contactPerson'), text('Phone', 'phone'), text('Email', 'email'), text('Tax number', 'taxId'), status('Tier', 'tier'), text('Branch', (r, n) => n('branches', r.branchId)), status(), day('Added', 'createdAt')],
};

export const KINDS: Record<ExportName, ExportKind> = {
  products: {
    title: 'Products', area: 'products', module: 'products', query: ListProductsQuery, names: { product_categories: ['categoryId'] },
    columns: [text('SKU', 'sku'), text('Name', 'name'), text('Category', (r, n) => n('product_categories', r.categoryId)), text('Unit', 'unitCode'), secret('Price', 'price'), text('Barcode', 'barcode'), number('Reorder level', 'reorderLevel'), number('Weight (kg)', 'weightKg'), yes('Batches', 'isBatchTracked'), yes('Expires', 'hasExpiry'), status(), day('Added', 'createdAt')],
  },
  customers: { ...partner, title: 'Customers', module: 'customers', fixed: { role: 'customer' } },
  suppliers: { ...partner, title: 'Suppliers', module: 'suppliers', fixed: { role: 'supplier' } },
  locations: {
    title: 'Warehouses', area: 'locations', module: 'locations', query: ListLocationsQuery, names: { branches: ['branchId'] },
    columns: [text('Code', 'code'), text('Name', 'name'), status('Type', 'type'), text('Branch', (r, n) => n('branches', r.branchId)), text('Address', (r) => place(r.address)), text('Contact', 'contactName'), text('Phone', 'contactPhone'), status()],
  },
  orders: {
    title: 'Orders', area: 'orders', module: 'orders', query: ListOrdersQuery, names: { partners: ['customerPartnerId'], branches: ['branchId'] },
    columns: [text('Number', 'number'), day('Ordered', 'orderDate'), text('Customer', (r, n) => n('partners', r.customerPartnerId)), text('Their reference', 'customerReference'), text('Branch', (r, n) => n('branches', r.branchId)), status(), secret('Total', 'total'), text('Currency', 'currency'), text('Deliver to', (r) => place(r.deliveryAddress)), text('Contact', 'deliveryContactName'), text('Contact phone', 'deliveryContactPhone'), day('Deliver from', 'expectedDeliveryFrom'), day('Deliver by', 'expectedDeliveryTo'), text('Note', 'note')],
  },
  cash: {
    title: 'Cash on delivery', area: 'cash', module: 'cash', query: ListCollectionsQuery, names: { branches: ['branchId'] },
    columns: [text('Delivery', 'shipment'), text('Receiver', 'receiver'), text('Branch', (r, n) => n('branches', r.branchId)), text('Driver', 'who'), text('Client', 'client'), day('Collected on', 'at'), number('To collect', 'expected'), number('Collected', 'collected'), status('How', 'method'), text('Note', 'note'),
      number('Kept for the delivery', 'feeKept'), number('For the client', 'forClient'), status('With', 'status'), text('Given in as', 'handover'), text('Paid to the client as', 'payout')],
  },
  hires: {
    title: 'Vehicles given out', area: 'hires', module: 'hires', query: ListHiresQuery, names: { branches: ['branchId'] },
    columns: [text('Number', 'number'), text('Vehicle', 'vehicle'), status('Type', 'vehicleType'), status('Given to a', 'to'), text('Who has it', 'who'), text('Branch', (r, n) => n('branches', r.branchId)), day('Since', 'startsOn'), day('Should be back', 'endsOn'), day('Came back', 'endedOn'), number('Amount', 'amount'), status('Every', 'every'), number('Owes now', 'owed'), number('Of that late', 'late'), day('Late since', 'lateSince'), text('Currency', 'currency'), status()],
  },
  invoices: {
    title: 'Invoices', area: 'invoices', module: 'invoices', query: ListInvoicesQuery, names: { branches: ['branchId'] },
    columns: [text('Number', 'number'), day('Date', 'issuedOn'), day('Pay by', 'dueOn'), text('Customer', 'customer'), text('Order', 'order'), text('Branch', (r, n) => n('branches', r.branchId)), text('Status', (r) => (r.overdue ? 'Overdue' : words(r.status))), secret('Total', 'total'), number('Paid', 'paid'), number('Left', 'left'), text('Currency', 'currency')],
  },
  shipments: {
    title: 'Shipments', area: 'shipments', module: 'shipments', query: ListShipmentsQuery, names: { branches: ['branchId'], drivers: ['driverId'], vehicles: ['vehicleId'], orders: ['orderId'] },
    columns: [text('Number', 'number'), text('Order', (r, n) => n('orders', r.orderId)), text('Branch', (r, n) => n('branches', r.branchId)), status(), text('Receiver', 'receiverName'), text('Receiver phone', 'receiverPhone'), text('Deliver to', (r) => place(r.destinationAddress)), text('Driver', (r, n) => n('drivers', r.driverId)), text('Vehicle', (r, n) => n('vehicles', r.vehicleId)), text('Transport company', 'providerName'), text('Rented truck', 'truckPlate'), text('Rented truck driver', 'truckDriver'), day('Deliver by', 'expectedDeliveryTo'), day('Dispatched', 'dispatchedAt'), day('Delivered', 'deliveredAt'), text('On time', (r) => (r.onTime == null ? '' : r.onTime ? 'Yes' : 'No'))],
  },
  routes: {
    title: 'Routes', area: 'shipments', module: 'routes', query: ListRoutesQuery, names: { branches: ['branchId'], drivers: ['driverId'], vehicles: ['vehicleId'] },
    columns: [text('Number', 'number'), day('Day', 'day'), text('From', 'start'), text('Branch', (r, n) => n('branches', r.branchId)), text('Driver', (r, n) => n('drivers', r.driverId)), text('Vehicle', (r, n) => n('vehicles', r.vehicleId)), status(), number('Shipments', 'shipments'), number('Delivered', 'delivered'), number('Failed', 'failed'), number('Kilometres planned', 'km'), number('Minutes driving planned', 'minutes')],
  },
  plans: {
    title: 'Processes', area: 'processes', module: 'plans', query: ListRunsQuery, names: { branches: ['branchId'] },
    columns: [text('Number', 'number'), text('Name', 'title'), text('Template', 'process'), text('Branch', (r, n) => n('branches', r.branchId)), text('Goods', (r) => r.goods.map((g: Row) => `${g.planned ?? ''} ${g.unit} ${g.name}`.replace(/\s+/g, ' ').trim()).join(', ')), text('Status', (r) => ({ planned: 'Draft', running: 'Open', done: 'Closed' })[r.status as string] ?? words(r.status)), day('Starts', 'startsOn'), day('Expected end', 'endsOn'), day('Finish by', 'dueOn'), day('Finished', 'finishedAt'), number('Steps', 'steps'), number('Steps finished', 'finished'), text('Now', 'step'), yes('Late', 'late'), yes('Problem', 'problem')],
  },
  'process-counts': {
    title: 'Counts and gaps', area: 'processes', module: 'plans', query: ListRunsQuery, names: { branches: ['branchId'], locations: ['locationId'] },
    columns: [text('Process', 'number'), text('Name', 'title'), text('Step', 'step'), text('Branch', (r, n) => n('branches', r.branchId)), text('Warehouse', (r, n) => n('locations', r.locationId)), text('Order', 'order'), text('Product', 'product'), text('Unit', 'unit'),
      number('Expected', 'expected'), number('Counted', 'counted'), number('Difference', 'gap'), text('Counted by', 'countedBy'), day('Counted on', 'countedAt'), text('Approved by', 'approvedBy'), day('Approved on', 'approvedAt'), number('Times counted', 'times'),
      text('Reason', 'reason'), text('Who pays', (r) => (r.payer === 'business' ? 'The business' : words(r.payer))), text('Name of who pays', 'payerName'), number('Amount to pay', 'payAmount'), day('Paid on', 'paidAt')],
  },
  transfers: {
    title: 'Transfers', area: 'transfers', module: 'transfers', query: ListTransfersQuery, names: { locations: ['sourceLocationId', 'destinationLocationId'] },
    columns: [text('Number', 'number'), text('From', (r, n) => n('locations', r.sourceLocationId)), text('To', (r, n) => n('locations', r.destinationLocationId)), status(), day('Made', 'createdAt'), day('Expected', 'expectedArrivalAt'), day('Sent', 'dispatchedAt'), day('Received', 'receivedAt'), text('Note', 'note')],
  },
  stock: {
    title: 'Stock levels', area: 'inventory', module: 'inventory', query: StockQuery,
    columns: [text('SKU', 'sku'), text('Product', 'productName'), text('Unit', 'unitCode'), text('Warehouse', 'locationName'), text('Batch', 'batchNumber'), day('Expires', 'expiresAt'), number('On hand', 'onHand'), number('Reserved', 'reserved'), number('Available', 'available'), number('Reorder level', 'reorderLevel'), yes('Low stock', 'lowStock'), yes('Recalled', 'recalled')],
  },
  'goods-receipts': {
    title: 'Goods receipts', area: 'inventory', module: 'stock_records', query: ListReceiptsQuery, names: { locations: ['locationId'], partners: ['supplierPartnerId'] },
    columns: [text('Number', 'number'), day('Received', 'receivedAt'), text('Warehouse', (r, n) => n('locations', r.locationId)), text('Supplier', (r, n) => n('partners', r.supplierPartnerId)), text('Reference', 'reference'), status(), text('Note', 'note')],
  },
  drivers: {
    title: 'Drivers', area: 'drivers', module: 'fleet', query: ListDriversQuery, names: { branches: ['branchId'] },
    columns: [text('Code', 'code'), text('Name', 'fullName'), text('Phone', 'phone'), text('Email', 'email'), text('Licence number', 'licenceNumber'), text('Licence class', 'licenceClass'), day('Licence expires', 'licenceExpiresAt'), status('Employment', 'employmentType'), text('Branch', (r, n) => n('branches', r.branchId)), status('Availability', 'availability'), status()],
  },
  vehicles: {
    title: 'Vehicles', area: 'vehicles', module: 'fleet', query: ListVehiclesQuery, names: { branches: ['branchId'], drivers: ['assignedDriverId'] },
    columns: [text('Code', 'code'), text('Registration', 'registrationNumber'), status('Type', 'type'), text('Make', 'make'), text('Model', 'model'), number('Year', 'year'), number('Capacity', 'capacity'), text('Capacity unit', 'capacityUnit'), text('Assigned to', (r, n) => n('drivers', r.assignedDriverId)), status('Ownership', 'ownership'), number('Odometer (km)', 'odometerKm'), text('Branch', (r, n) => n('branches', r.branchId)), status('Availability', 'availability'), status()],
  },
  employees: {
    title: 'Employees', area: 'employees', query: ListEmployeesQuery,
    columns: [text('Name', 'fullName'), text('Email', 'email'), text('Phone', 'phone'), status(), day('Last signed in', 'lastLoginAt'), day('Added', 'createdAt')],
  },
  'delivery-costs': {
    title: 'Delivery costs', area: 'costs', module: 'costs', query: CostReportQuery,
    columns: [text('Group', 'label'), number('Cost', 'total'), number('Shipments', 'shipments'), number('Units delivered', 'unitsDelivered'), number('Cost per unit', 'costPerUnit')],
  },
  analytics: {
    title: 'Analytics', area: 'analytics', module: 'analytics', query: AnalyticsQuery,
    columns: [day('From', 'date'), ...FIGURES],
  },
  'analytics-list': {
    title: 'Analytics side by side', area: 'analytics', module: 'analytics', query: RankQuery,
    columns: [text('Name', 'name'), ...FIGURES],
  },
  'analytics-processes': {
    title: 'Analytics of processes', area: 'analytics', module: 'analytics', query: AnalyticsQuery,
    columns: [text('Template', 'name'), number('Closed', 'closed'), number('Usual days', 'days'), number('Units in', 'came'), number('Units missing', 'missing'), number('Short when they came in', 'short'), number('Share missing', 'share')],
  },
  'analytics-trips': {
    title: 'Analytics of trips', area: 'analytics', module: 'analytics', query: TripsQuery,
    columns: [text('Name', 'name'), number('Trips', 'trips'), number('Delivered', 'delivered'), number('On time', 'onTime'), number('Late', 'late'), number('Failed', 'failed'), number('Usual minutes', 'minutes'), number('Km', 'km'), number('Km an hour', 'kmh'), secret('Best hour to leave', 'bestHour'), secret('Slowest hour to leave', 'worstHour'), secret('Delivery costs', 'deliveryCosts'), secret('Service', 'service'), secret('Short on arrival', 'missing'), secret('Worth of what was short', 'missingValue')],
  },
};
