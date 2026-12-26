/**
 * Roles a new business starts with, so its owner can add people at once instead of ticking many boxes. They are ordinary roles: the business changes or deletes them.
 */
import { levelOf, PERMISSIONS } from './permissions.catalog';

export const STARTER_ROLES: { name: string; description: string; permissions: string[] }[] = [
  {
    name: 'Dispatcher', description: 'Plans deliveries and routes, gives them to riders and follows them.',
    permissions: ['dashboard.view', 'partners.view', 'partners.manage', 'shipments.view', 'shipments.manage', 'shipments.dispatch', 'fleet.view', 'fleet.manage', 'cash.view', 'cash.receive', 'private.contacts', 'private.prices'],
  },
  {
    name: 'Accounts', description: 'Writes down what clients pay, counts cash a second time and pays clients and riders. Somebody else lets off or takes back a payment.',
    permissions: ['dashboard.view', 'partners.view', 'fleet.view', 'shipments.view', 'cash.view', 'cash.confirm', 'cash.payout', 'invoices.view', 'invoices.manage', 'private.contacts', 'private.prices'],
  },
  {
    name: 'Internal control', description: 'Sees everything that happens, in every branch, and changes nothing.',
    permissions: PERMISSIONS.filter((p) => levelOf(p.key) === 'see').map((p) => p.key),
  },
];
