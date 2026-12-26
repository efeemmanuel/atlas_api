/**
 * Roles a new business starts with, so its owner can add people at once instead of ticking 150 boxes. They are ordinary roles: the business changes or deletes them.
 * `module`: only where that is on. Whoever counts gets nothing that shows an amount (no stock, orders or notifications), or blind counting would mean nothing.
 */
import { levelOf, PERMISSIONS } from './permissions.catalog';

const NOT_FOR_CONTROL = ['private.costs', 'support.all', 'billing.view', 'integrations.view', 'leave.view'];

export const STARTER_ROLES: { name: string; description: string; module: string | null; /** Not where this is on. */ without?: string; permissions: string[] }[] = [
  {
    name: 'Storekeeper', module: 'plans', description: 'Counts goods that come in, move and go out. Is not told how many there should be.',
    permissions: ['products.view', 'locations.view', 'processes.view', 'processes.count', 'files.upload', 'support.use'],
  },
  {
    name: 'Supervisor', module: 'plans', description: 'Opens processes, approves what others counted, and closes them.',
    permissions: [
      'dashboard.view', 'reports.view', 'products.view', 'locations.view', 'inventory.view', 'chain.view', 'partners.view', 'orders.view', 'shipments.view', 'processes.view', 'processes.update', 'processes.approve', 'processes.open',
      'processes.close', 'warnings.view', 'warnings.manage', 'alerts.view', 'alerts.acknowledge', 'tasks.view', 'tasks.manage', 'private.staff', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Office', module: 'plans', description: 'Writes processes and orders, and looks after customers and suppliers. Somebody else opens and approves.',
    permissions: [
      'dashboard.view', 'reports.view', 'products.view', 'locations.view', 'inventory.view', 'partners.view', 'partners.create', 'partners.edit', 'orders.view', 'orders.create', 'orders.edit', 'orders.confirm', 'invoices.view', 'shipments.view',
      'processes.view', 'processes.start', 'processes.update', 'alerts.view', 'private.customers', 'private.numbers', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Dispatcher', module: 'shipments', description: 'Plans deliveries and routes, gives them to drivers and follows them.',
    permissions: [
      'dashboard.view', 'reports.view', 'partners.view', 'partners.create', 'orders.view', 'locations.view', 'shipments.view', 'shipments.manage', 'shipments.assign', 'shipments.dispatch', 'shipments.deliver', 'shipments.cancel', 'pod.record', 'messages.send', 'road.handle', 'road.zones',
      'drivers.view', 'drivers.manage', 'vehicles.view', 'costs.view', 'costs.record', 'trips.money', 'alerts.view', 'alerts.acknowledge', 'warnings.view', 'cash.view', 'cash.receive', 'private.customers', 'private.staff', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Ticket office', module: 'passengers', description: 'Sells seats, boards passengers and sends the bus off. Somebody else cancels paid tickets.',
    permissions: ['passengers.view', 'passengers.sell', 'passengers.run', 'vehicles.view', 'drivers.view', 'alerts.view', 'private.customers', 'private.prices', 'files.upload', 'support.use'],
  },
  {
    name: 'Terminal manager', module: 'passengers', description: 'Plans trips, chooses buses and drivers, and gives money back when a ticket is cancelled.',
    permissions: [
      'dashboard.view', 'reports.view', 'passengers.view', 'passengers.plan', 'passengers.sell', 'passengers.run', 'passengers.refund', 'vehicles.view', 'drivers.view', 'drivers.manage', 'warnings.view', 'alerts.view', 'alerts.acknowledge',
      'private.customers', 'private.staff', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Accounts', module: 'fleet', description: 'Writes down what clients and drivers pay, counts cash a second time and pays clients. Somebody else lets off or takes back a payment.',
    permissions: [
      'dashboard.view', 'reports.view', 'partners.view', 'vehicles.view', 'drivers.view', 'shipments.view', 'hires.view', 'hires.pay', 'cash.view', 'cash.confirm', 'cash.payout', 'invoices.view', 'invoices.manage', 'payments.record', 'costs.view', 'alerts.view',
      'private.customers', 'private.staff', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Shop assistant', module: 'orders', without: 'plans', description: 'Takes orders, hands them over or sends them with a rider, and writes down goods that come in.',
    permissions: [
      'dashboard.view', 'products.view', 'locations.view', 'inventory.view', 'inventory.receive', 'partners.view', 'partners.create', 'orders.view', 'orders.create', 'orders.edit', 'orders.confirm', 'orders.hand_over', 'invoices.view', 'payments.record',
      'shipments.view', 'shipments.manage', 'shipments.assign', 'shipments.dispatch', 'shipments.deliver', 'pod.record', 'messages.send', 'alerts.view', 'private.customers', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Internal control', module: null, description: 'Sees everything that happens, in every branch, and changes nothing. Cost prices are left out.',
    permissions: [...PERMISSIONS.filter((p) => levelOf(p.key) === 'see' && !NOT_FOR_CONTROL.includes(p.key)).map((p) => p.key), 'support.use'],
  },
];
