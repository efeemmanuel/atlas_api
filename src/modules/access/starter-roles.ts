/**
 * Roles a new business starts with, so its owner can add people at once instead of ticking many boxes. They are ordinary roles: the business changes or deletes them.
 */
import { levelOf, PERMISSIONS } from './permissions.catalog';

const NOT_FOR_CONTROL = ['support.all', 'billing.view', 'integrations.view', 'ai.ask'];

export const STARTER_ROLES: { name: string; description: string; permissions: string[] }[] = [
  {
    name: 'Dispatcher', description: 'Plans deliveries and routes, gives them to riders and follows them.',
    permissions: [
      'dashboard.view', 'reports.view', 'partners.view', 'partners.create', 'shipments.view', 'shipments.manage', 'shipments.assign', 'shipments.dispatch', 'shipments.deliver', 'shipments.cancel', 'pod.record', 'messages.send', 'road.handle', 'road.zones',
      'drivers.view', 'drivers.manage', 'vehicles.view', 'alerts.view', 'alerts.acknowledge', 'cash.view', 'cash.receive', 'private.customers', 'private.staff', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Accounts', description: 'Writes down what clients pay, counts cash a second time and pays clients and riders. Somebody else lets off or takes back a payment.',
    permissions: [
      'dashboard.view', 'reports.view', 'partners.view', 'vehicles.view', 'drivers.view', 'shipments.view', 'cash.view', 'cash.confirm', 'cash.payout', 'cash.riders', 'invoices.view', 'invoices.manage', 'payments.record', 'alerts.view',
      'private.customers', 'private.staff', 'private.prices', 'files.upload', 'support.use',
    ],
  },
  {
    name: 'Internal control', description: 'Sees everything that happens, in every branch, and changes nothing.',
    permissions: [...PERMISSIONS.filter((p) => levelOf(p.key) === 'see' && !NOT_FOR_CONTROL.includes(p.key)).map((p) => p.key), 'support.use'],
  },
];
