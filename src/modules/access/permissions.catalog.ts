/**
 * Every permission in Atlas, kept in code (it only changes when the product changes).
 * Later modules add their own lines here, e.g. 'orders.confirm'.
 *
 * `label` finishes the sentence "You don't have permission to ...".
 * `module` hides the permission while that module is switched off (null = always shown).
 */
export interface PermissionDef {
  key: string;
  area: string;
  label: string;
  module: string | null;
}

export const PERMISSIONS: PermissionDef[] = [
  { key: 'settings.view', area: 'Settings', label: 'view business settings', module: null },
  { key: 'settings.manage', area: 'Settings', label: 'change business settings and modules', module: null },

  { key: 'integrations.manage', area: 'Settings', label: 'connect email, SMS, file storage and AI providers', module: null },
  { key: 'files.upload', area: 'Settings', label: 'upload files (photos, receipts, documents)', module: null },

  { key: 'branches.view', area: 'Branches', label: 'view branches', module: null },
  { key: 'branches.manage', area: 'Branches', label: 'create, edit and deactivate branches', module: null },

  { key: 'employees.view', area: 'Employees', label: 'view employees and invitations', module: null },
  { key: 'employees.invite', area: 'Employees', label: 'invite or add employees', module: null },
  { key: 'employees.edit', area: 'Employees', label: 'edit employees', module: null },
  { key: 'employees.deactivate', area: 'Employees', label: 'deactivate or reactivate employees', module: null },

  { key: 'products.view', area: 'Products', label: 'view products, categories and units', module: 'products' },
  { key: 'products.create', area: 'Products', label: 'create products, categories and units', module: 'products' },
  { key: 'products.edit', area: 'Products', label: 'edit or deactivate products and categories', module: 'products' },

  { key: 'locations.view', area: 'Warehouses', label: 'view locations', module: 'warehouses' },
  { key: 'locations.manage', area: 'Warehouses', label: 'create, edit and deactivate locations', module: 'warehouses' },

  { key: 'drivers.view', area: 'Drivers', label: 'view drivers', module: 'fleet' },
  { key: 'drivers.manage', area: 'Drivers', label: 'add, edit, suspend and deactivate drivers', module: 'fleet' },

  { key: 'inventory.view', area: 'Inventory', label: 'view stock, batches and the stock ledger', module: 'inventory' },
  { key: 'inventory.receive', area: 'Inventory', label: 'receive goods', module: 'inventory' },
  { key: 'inventory.adjust', area: 'Inventory', label: 'adjust stock, set opening balances and recall batches', module: 'inventory' },

  { key: 'shipments.view', area: 'Shipments', label: 'view shipments', module: 'shipments' },
  { key: 'shipments.manage', area: 'Shipments', label: 'create, assign and update shipments', module: 'shipments' },

  { key: 'pod.record', area: 'Proof of delivery', label: 'issue delivery links and record corrections', module: 'shipments' },

  { key: 'costs.view', area: 'Delivery costs', label: 'view delivery costs and reports', module: 'costs' },
  { key: 'costs.record', area: 'Delivery costs', label: 'record delivery costs and cost types', module: 'costs' },
  { key: 'costs.reverse', area: 'Delivery costs', label: 'reverse delivery costs', module: 'costs' },

  { key: 'alerts.view', area: 'Alerts', label: 'see alerts', module: 'alerts' },
  { key: 'alerts.acknowledge', area: 'Alerts', label: 'acknowledge and close alerts', module: 'alerts' },
  { key: 'alerts.configure', area: 'Alerts', label: 'change alert rules', module: 'alerts' },

  { key: 'ai.use', area: 'AI assistants', label: 'draft orders and records from messages and paperwork with AI', module: null },

  { key: 'reports.view', area: 'Reports and dashboard', label: 'view the dashboard and download reports', module: 'reports' },

  { key: 'handovers.make', area: 'Chain of custody', label: 'start handovers and enter the first count', module: 'inventory' },
  { key: 'handovers.check', area: 'Chain of custody', label: 'check handovers (blind count)', module: 'inventory' },
  { key: 'chain.view', area: 'Chain of custody', label: 'see the chain of custody and integrity check', module: 'inventory' },

  { key: 'orders.view', area: 'Orders', label: 'view orders', module: 'orders' },
  { key: 'orders.create', area: 'Orders', label: 'create, edit and confirm orders', module: 'orders' },
  { key: 'orders.cancel', area: 'Orders', label: 'cancel orders', module: 'orders' },

  { key: 'transfers.view', area: 'Transfers', label: 'view transfers', module: 'transfers' },
  { key: 'transfers.create', area: 'Transfers', label: 'create, confirm and cancel transfers', module: 'transfers' },
  { key: 'transfers.dispatch', area: 'Transfers', label: 'dispatch transfers', module: 'transfers' },
  { key: 'transfers.receive', area: 'Transfers', label: 'receive transfers', module: 'transfers' },

  { key: 'production.view', area: 'Production', label: 'view production records', module: 'production' },
  { key: 'production.record', area: 'Production', label: 'record and void production', module: 'production' },

  { key: 'vehicles.view', area: 'Vehicles', label: 'view vehicles, documents and maintenance', module: 'fleet' },
  { key: 'vehicles.manage', area: 'Vehicles', label: 'manage vehicles, documents and maintenance', module: 'fleet' },

  { key: 'tasks.view', area: 'Tasks', label: "see the tasks of everyone in your branches (your own are always shown)", module: null },
  { key: 'tasks.manage', area: 'Tasks', label: 'add, give, change and delete tasks', module: null },

  { key: 'partners.view', area: 'Customers and suppliers', label: 'view customers and suppliers', module: null },
  { key: 'partners.create', area: 'Customers and suppliers', label: 'add customers and suppliers', module: null },
  { key: 'partners.edit', area: 'Customers and suppliers', label: 'edit or deactivate customers and suppliers', module: null },

  { key: 'roles.view', area: 'Roles', label: 'view roles', module: null },
  { key: 'roles.manage', area: 'Roles', label: 'create roles and assign them to employees', module: null },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const findPermission = (key: string) => PERMISSIONS.find((p) => p.key === key);

export const ADMIN_ROLE_NAME = 'Administrator';
