/**
 * Every permission in Atlas, kept in code (it only changes when the product changes).
 *
 * `name` is what people tick in a role; it also finishes "You don't have permission to ...".
 * `description` says in one line what it lets them do.
 * `module` hides the permission while that module is switched off (null = always shown).
 * `from` is for a permission that was split off older ones: roles that held all of them get it too,
 * once, so nobody loses anything (AccessService.upgradeRoles). When you split again, raise
 * PERMISSIONS_VERSION and give the new lines `since`. A new permission without `from` starts unticked.
 */
export interface PermissionDef {
  key: string;
  area: string;
  name: string;
  description: string;
  module: string | null;
  from?: string[];
  /** The same, for roles that held at least one of these. */
  fromAny?: string[];
  /** Useless or unsafe without these; ticking it in a role ticks them too. */
  needs?: string[];
  /** The version that added it (default 1). */
  since?: number;
}

/** Roles remember the version they were last brought up to. */
export const PERMISSIONS_VERSION = 21;

export const PERMISSIONS: PermissionDef[] = [
  { key: 'settings.view', area: 'Settings', name: 'View business settings', description: 'See the business profile, regional settings, features and plan.', module: null },
  { key: 'settings.manage', area: 'Settings', name: 'Change business settings', description: 'Edit the business name, contacts, currency, time zone and which steps need a second count.', module: null },
  { key: 'settings.lists', area: 'Settings', name: 'Manage reason lists', description: 'Add and edit the reasons people pick from: stock adjustments and vehicle document types.', module: null, from: ['settings.manage'] },
  { key: 'appearance.manage', area: 'Settings', name: 'Change the look of the app', description: 'Pick the theme, brand colour, logo, 3D and animations for everyone in the business.', module: null, from: ['settings.manage'] },
  { key: 'files.upload', area: 'Settings', name: 'Upload files', description: 'Attach photos, receipts and documents.', module: null },

  { key: 'templates.view', area: 'Message templates', name: 'View message templates', description: 'See the words of every email and SMS Atlas sends for the business, and what was sent by hand.', module: null, from: ['settings.manage'], since: 16 },
  { key: 'templates.manage', area: 'Message templates', name: 'Design message templates', description: 'Write and design emails and SMS, choose which one goes out, and try them. Owners are told when words to customers change.', module: null, from: ['settings.manage'], since: 16, needs: ['templates.view'] },
  { key: 'templates.send', area: 'Message templates', name: 'Send own messages', description: 'Send a message somebody wrote to customers or colleagues, now or on a chosen day. Each one is recorded.', module: null, from: ['settings.manage'], since: 16, needs: ['templates.view'] },

  { key: 'integrations.view', area: 'Integrations', name: 'View integrations', description: 'See which outside services are connected and whether they are working. Keys are never shown.', module: null, from: ['integrations.manage'] },
  { key: 'integrations.manage', area: 'Integrations', name: 'Manage integrations', description: 'Connect, test, switch off and remove email, SMS and file storage services.', module: null },
  { key: 'integrations.ai', area: 'Integrations', name: 'Connect AI', description: "Connect the business's own AI account, choose its model, test it and switch it off.", module: null, from: ['integrations.manage'] },

  { key: 'branches.view', area: 'Branches', name: 'View branches', description: 'See the list of branches and their details.', module: null },
  { key: 'branches.manage', area: 'Branches', name: 'Add and edit branches', description: 'Create branches and change their details.', module: null },
  { key: 'branches.deactivate', area: 'Branches', name: 'Open and close branches', description: 'Deactivate a branch, or bring it back.', module: null, from: ['branches.manage'] },

  { key: 'employees.view', area: 'Employees', name: 'View employees', description: 'See employees and pending invitations.', module: null },
  { key: 'employees.invite', area: 'Employees', name: 'Invite employees', description: 'Invite or add people, and resend or cancel invitations.', module: null },
  { key: 'employees.edit', area: 'Employees', name: 'Edit employees', description: "Change a person's name, phone and other details.", module: null },
  { key: 'employees.deactivate', area: 'Employees', name: 'Deactivate employees', description: 'Stop a person signing in, or let them back in.', module: null },
  { key: 'employees.import', area: 'Employees', name: 'Import employees', description: 'Add or deactivate many people at once from a spreadsheet.', module: null, from: ['employees.invite', 'employees.deactivate'] },
  { key: 'employees.export', area: 'Employees', name: 'Save employees to a file', description: 'Download employees as an Excel or CSV file. Each download is recorded.', module: null, since: 3, needs: ['employees.view'] },

  // Asking for leave, going out of office and deciding about the people under you need no permission: everyone has those.
  { key: 'staff.view', area: 'Staff', name: 'View the staff directory', description: 'See every department and team, who reports to whom, and who is away.', module: 'staff', since: 4 },
  { key: 'staff.manage', area: 'Staff', name: 'Manage departments, teams and line managers', description: "Make departments and teams, and set each person's job, place and line manager.", module: 'staff', since: 4, needs: ['staff.view'] },
  { key: 'staff.export', area: 'Staff', name: 'Save the staff directory to a file', description: 'Download it as an Excel or CSV file. Each download is recorded.', module: 'staff', since: 4, needs: ['staff.view'] },
  { key: 'leave.view', area: 'Leave', name: "View everyone's leave", description: 'See all leave requests, balances and the leave calendar. Reasons stay with those who decide.', module: 'staff', since: 4 },
  { key: 'leave.approve', area: 'Leave', name: "Approve anyone's leave", description: 'Decide about leave of the whole business, never about your own. Line managers decide about their own people without this.', module: 'staff', since: 4, needs: ['leave.view'] },
  { key: 'leave.setup', area: 'Leave', name: 'Set up leave', description: 'Kinds of leave, days a year (also for one person), working days and public holidays.', module: 'staff', since: 4, needs: ['leave.view'] },
  { key: 'leave.export', area: 'Leave', name: 'Save leave to a file', description: 'Download leave requests as an Excel or CSV file. Each download is recorded.', module: 'staff', since: 4, needs: ['leave.view'] },

  { key: 'roles.view', area: 'Roles', name: 'View roles', description: 'See the roles and what each one allows.', module: null },
  { key: 'roles.manage', area: 'Roles', name: 'Create and edit roles', description: 'Make roles and choose what they allow. Give this only to people you trust with everything.', module: null },
  { key: 'roles.assign', area: 'Roles', name: 'Give roles to people', description: 'Choose which roles a person has and the branches they apply to.', module: null, from: ['roles.manage'] },
  { key: 'roles.delete', area: 'Roles', name: 'Delete roles', description: 'Remove a role nobody is using.', module: null, from: ['roles.manage'] },

  // Whoever doesn't hold these gets dots (or nothing) instead, everywhere: private-details.ts.
  { key: 'private.customers', area: 'Private details', name: "See customers' and suppliers' phones and emails", description: 'Without this they show as dots on every screen and in every file, also on orders and deliveries.', module: null, since: 3, fromAny: ['partners.view', 'orders.view', 'shipments.view', 'chain.view'] },
  { key: 'private.staff', area: 'Private details', name: "See staff and drivers' phones and emails", description: 'Without this they show as dots, emergency contacts too. People always see their own.', module: null, since: 3, fromAny: ['employees.view', 'drivers.view', 'shipments.view', 'locations.view', 'tasks.manage'] },
  { key: 'private.numbers', area: 'Private details', name: 'See licence, tax and document numbers', description: "Driver's licences, tax numbers of customers and suppliers, and vehicle papers. Expiry dates always show.", module: null, since: 3, fromAny: ['partners.view', 'drivers.view', 'vehicles.view'] },
  { key: 'private.prices', area: 'Private details', name: 'See prices and totals', description: 'Prices on orders, their totals, and order value on the dashboard and in analytics. Needed for writing orders.', module: null, since: 3, fromAny: ['orders.view', 'orders.create', 'orders.edit', 'dashboard.view', 'analytics.view', 'ai.orders'] },
  { key: 'private.costs', area: 'Private details', name: 'See what goods cost the business', description: 'Cost prices of products, and so the profit on each sale. Nobody gets this by themselves.', module: null, since: 10 },
  { key: 'private.servicing', area: 'Private details', name: 'See what servicing cost', description: 'The cost of each service and repair on a vehicle.', module: 'fleet', since: 3, fromAny: ['vehicles.view', 'vehicles.maintenance'] },

  { key: 'products.view', area: 'Products', name: 'View products', description: 'See products, categories and units.', module: 'products' },
  { key: 'products.create', area: 'Products', name: 'Add products', description: 'Create new products.', module: 'products' },
  { key: 'products.edit', area: 'Products', name: 'Edit products', description: "Change a product's details.", module: 'products' },
  { key: 'products.deactivate', area: 'Products', name: 'Deactivate products', description: 'Stop a product being used, or bring it back.', module: 'products', from: ['products.edit'] },
  { key: 'products.setup', area: 'Products', name: 'Manage categories and units', description: 'Add and change product categories and units of measure.', module: 'products', from: ['products.create', 'products.edit'] },
  { key: 'products.import', area: 'Products', name: 'Import products', description: 'Add many products at once from a spreadsheet.', module: 'products', from: ['products.create'] },
  { key: 'products.export', area: 'Products', name: 'Save products to a file', description: 'Download products as an Excel or CSV file. Each download is recorded.', module: 'products', since: 3, needs: ['products.view'] },

  { key: 'locations.view', area: 'Warehouses', name: 'View warehouses', description: 'See warehouses, shops and factory floors.', module: 'locations' },
  { key: 'locations.manage', area: 'Warehouses', name: 'Add and edit warehouses', description: 'Create warehouses, shops and factory floors, and change their details.', module: 'locations' },
  { key: 'locations.deactivate', area: 'Warehouses', name: 'Open and close warehouses', description: 'Deactivate a warehouse, or bring it back.', module: 'locations', from: ['locations.manage'] },
  { key: 'locations.export', area: 'Warehouses', name: 'Save warehouses to a file', description: 'Download warehouses as an Excel or CSV file. Each download is recorded.', module: 'locations', since: 3, needs: ['locations.view'] },

  { key: 'products.prices', area: 'Products', name: 'Set prices', description: 'Set what each product sells for. With fixed prices on, selling below it needs approval, and the owners are told about every change.', module: 'products', since: 8, needs: ['products.view', 'private.prices'] },

  { key: 'partners.view', area: 'Customers and suppliers', name: 'View customers and suppliers', description: 'See customers, suppliers and their addresses.', module: null },
  { key: 'partners.create', area: 'Customers and suppliers', name: 'Add customers and suppliers', description: 'Create new customers and suppliers.', module: null },
  { key: 'partners.edit', area: 'Customers and suppliers', name: 'Edit customers and suppliers', description: 'Change their details and delivery addresses.', module: null },
  { key: 'partners.deactivate', area: 'Customers and suppliers', name: 'Deactivate customers and suppliers', description: 'Stop a customer or supplier being used, or bring them back.', module: null, from: ['partners.edit'] },
  { key: 'partners.import', area: 'Customers and suppliers', name: 'Import customers and suppliers', description: 'Add many at once from a spreadsheet.', module: null, from: ['partners.create'] },
  { key: 'partners.export', area: 'Customers and suppliers', name: 'Save customers and suppliers to a file', description: 'Download customers and suppliers as an Excel or CSV file. Each download is recorded.', module: null, since: 3, needs: ['partners.view'] },

  { key: 'orders.view', area: 'Orders', name: 'View orders', description: 'See customer orders and how far along they are.', module: 'orders' },
  { key: 'orders.create', area: 'Orders', name: 'Create orders', description: 'Enter new customer orders as drafts.', module: 'orders', needs: ['private.prices'] },
  { key: 'orders.edit', area: 'Orders', name: 'Edit orders', description: 'Change an order before it is confirmed.', module: 'orders', from: ['orders.create'], needs: ['private.prices'] },
  { key: 'orders.confirm', area: 'Orders', name: 'Confirm orders', description: 'Approve a draft order so it can be shipped.', module: 'orders', from: ['orders.create'] },
  { key: 'orders.discount', area: 'Orders', name: 'Approve discounts', description: 'Decide about orders that sell below the price. Never about an order you priced yourself.', module: 'orders', since: 8, needs: ['orders.view', 'private.prices'] },
  { key: 'orders.hand_over', area: 'Orders', name: 'Hand over orders', description: 'Write down that a customer got their order, without a delivery. It takes the goods out of stock.', module: 'orders', since: 21, from: ['orders.confirm'], needs: ['orders.view'] },
  { key: 'orders.cancel', area: 'Orders', name: 'Cancel orders', description: 'Stop an order that is no longer wanted.', module: 'orders' },
  { key: 'orders.hear', area: 'Orders', name: 'Hear about every sale', description: 'A notification each time an order is confirmed in their branches. The people who run the business get it without this.', module: 'orders', since: 14, needs: ['orders.view'] },
  { key: 'orders.export', area: 'Orders', name: 'Save orders to a file', description: 'Download orders as an Excel or CSV file. Each download is recorded.', module: 'orders', since: 3, needs: ['orders.view'] },

  { key: 'invoices.view', area: 'Invoices and payments', name: 'View invoices and payments', description: 'See what customers owe, what they paid, and deliveries nobody invoiced yet.', module: 'invoices', since: 10, needs: ['private.prices'] },
  { key: 'invoices.manage', area: 'Invoices and payments', name: 'Make and send invoices', description: 'Make an invoice for an order or a service and email it to the customer.', module: 'invoices', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'invoices.void', area: 'Invoices and payments', name: 'Cancel invoices', description: 'Cancel an invoice nothing was paid on, with a reason.', module: 'invoices', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'payments.record', area: 'Invoices and payments', name: 'Record payments', description: 'Write down money that customers paid.', module: 'invoices', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'payments.reverse', area: 'Invoices and payments', name: 'Reverse payments', description: 'Take back a payment recorded by mistake. The owners are told each time.', module: 'invoices', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'invoices.export', area: 'Invoices and payments', name: 'Save invoices to a file', description: 'Download invoices as an Excel or CSV file. Each download is recorded.', module: 'invoices', since: 10, needs: ['invoices.view'] },

  { key: 'shipments.view', area: 'Shipments', name: 'View shipments', description: 'See shipments, their progress and proof of delivery.', module: 'shipments' },
  { key: 'shipments.manage', area: 'Shipments', name: 'Create and edit shipments', description: 'Plan shipments from orders and change their details.', module: 'shipments' },
  { key: 'shipments.assign', area: 'Shipments', name: 'Assign drivers and vehicles', description: 'Choose who carries a shipment: a driver and vehicle, or a transport company.', module: 'shipments', from: ['shipments.manage'] },
  { key: 'shipments.dispatch', area: 'Shipments', name: 'Send shipments out', description: 'Mark a shipment ready, dispatched and on the road.', module: 'shipments', from: ['shipments.manage'] },
  { key: 'shipments.deliver', area: 'Shipments', name: 'Record delivery results', description: 'Mark a shipment delivered, failed, retried or returned, and note delays.', module: 'shipments', from: ['shipments.manage'] },
  { key: 'shipments.cancel', area: 'Shipments', name: 'Cancel shipments', description: 'Stop a shipment that will not go out.', module: 'shipments', from: ['shipments.manage'] },
  { key: 'shipments.reasons', area: 'Shipments', name: 'Manage delivery reasons', description: 'Add to the list of reasons for failed and late deliveries.', module: 'shipments', from: ['shipments.manage'] },
  { key: 'messages.send', area: 'Shipments', name: 'Write to customers and colleagues', description: 'Send a message about a delivery: to the customer by WhatsApp, email or SMS, or to a colleague in Atlas.', module: 'shipments', since: 17, from: ['pod.record'], needs: ['shipments.view'] },
  { key: 'road.handle', area: 'Shipments', name: 'Handle problems on the road', description: 'Write down what was done about a long stop, a detour, a breakdown or an SOS. They also hear when a driver presses SOS.', module: 'shipments', since: 17, from: ['shipments.dispatch'], needs: ['shipments.view'] },
  { key: 'road.zones', area: 'Shipments', name: 'Manage zones on the map', description: 'Mark places and danger areas, and choose who hears when a vehicle gets there.', module: 'shipments', since: 17, from: ['shipments.manage'], needs: ['vehicles.view'] },
  { key: 'trips.release', area: 'Shipments', name: 'Let a vehicle go after a failed check', description: 'Send a vehicle out although the safety check failed, with a reason. The owners are told each time.', module: 'shipments', since: 18, needs: ['shipments.view'] },
  { key: 'shipments.export', area: 'Shipments', name: 'Save shipments to a file', description: 'Download shipments as an Excel or CSV file. Each download is recorded.', module: 'shipments', since: 3, needs: ['shipments.view'] },

  { key: 'pod.record', area: 'Proof of delivery', name: 'Send delivery links', description: 'Create the links drivers and receivers use to confirm loading and delivery.', module: 'shipments' },
  { key: 'pod.nocode', area: 'Proof of delivery', name: 'Deliver without the code', description: "Close a delivery when the customer can't give the code. It needs a reason, and the customer and the owners are told.", module: 'shipments', since: 8, needs: ['shipments.view'] },
  { key: 'pod.correct', area: 'Proof of delivery', name: 'Correct proof of delivery', description: 'Fix a mistake in a delivery record. The original is always kept.', module: 'shipments', from: ['pod.record'] },

  { key: 'transfers.view', area: 'Transfers', name: 'View transfers', description: 'See stock moving between warehouses.', module: 'transfers' },
  { key: 'transfers.create', area: 'Transfers', name: 'Create and edit transfers', description: 'Plan stock moves between warehouses.', module: 'transfers' },
  { key: 'transfers.confirm', area: 'Transfers', name: 'Confirm transfers', description: 'Approve a transfer so it can be sent.', module: 'transfers', from: ['transfers.create'] },
  { key: 'transfers.dispatch', area: 'Transfers', name: 'Send transfers out', description: 'Record stock leaving for another warehouse.', module: 'transfers' },
  { key: 'transfers.receive', area: 'Transfers', name: 'Receive transfers', description: 'Record what arrived, and any shortage or damage.', module: 'transfers' },
  { key: 'transfers.cancel', area: 'Transfers', name: 'Cancel transfers', description: 'Stop a transfer that will not go ahead.', module: 'transfers', from: ['transfers.create'] },
  { key: 'transfers.export', area: 'Transfers', name: 'Save transfers to a file', description: 'Download transfers as an Excel or CSV file. Each download is recorded.', module: 'transfers', since: 3, needs: ['transfers.view'] },

  { key: 'inventory.view', area: 'Inventory', name: 'View stock', description: 'See stock levels, batches, goods receipts and the stock ledger.', module: 'inventory' },
  { key: 'inventory.receive', area: 'Inventory', name: 'Receive goods', description: 'Record goods coming in and add them to stock.', module: 'inventory' },
  { key: 'inventory.void', area: 'Inventory', name: 'Void goods receipts', description: 'Undo a goods receipt that was entered by mistake.', module: 'stock_records', from: ['inventory.receive'] },
  { key: 'inventory.adjust', area: 'Inventory', name: 'Adjust stock', description: 'Correct stock for damage, loss or a recount.', module: 'inventory' },
  { key: 'losses.confirm', area: 'Inventory', name: 'Confirm damage and losses', description: 'Look at the goods somebody else reported as damaged, missing or found, and say whether it is true.', module: 'stock_records', since: 8, from: ['inventory.adjust'] },
  { key: 'losses.approve', area: 'Inventory', name: 'Approve damage and losses', description: 'Decide whether reported damage, losses and finds change the stock. Never about your own report. Can be limited to people from outside the branch.', module: 'stock_records', since: 8, needs: ['inventory.view'] },
  { key: 'inventory.opening', area: 'Inventory', name: 'Set opening balances', description: 'Enter the stock you had when you started using Atlas.', module: 'inventory', from: ['inventory.adjust'] },
  { key: 'inventory.recall', area: 'Inventory', name: 'Recall batches', description: 'Block a batch and see everywhere it went.', module: 'inventory', from: ['inventory.adjust'] },
  { key: 'inventory.verify', area: 'Inventory', name: 'Check the stock ledger', description: 'Run the check that stock levels match every recorded movement.', module: 'inventory', from: ['inventory.adjust'] },
  { key: 'inventory.export', area: 'Inventory', name: 'Save stock levels and goods receipts to a file', description: 'Download stock levels and goods receipts as an Excel or CSV file. Each download is recorded.', module: 'inventory', since: 3, needs: ['inventory.view'] },

  { key: 'counts.view', area: 'Stock counts', name: 'View stock counts', description: 'See every stock count, what was counted and what was put right.', module: 'counts', since: 5, from: ['inventory.view'] },
  { key: 'counts.fill', area: 'Stock counts', name: 'Count stock', description: 'Fill in the sheet and send it for approval. Stock does not change until somebody else approves it.', module: 'counts', since: 5, from: ['inventory.adjust'] },
  { key: 'counts.start', area: 'Stock counts', name: 'Start stock counts', description: 'Choose the warehouse, what to count and who counts it, and cancel a count.', module: 'counts', since: 5, from: ['inventory.adjust'], needs: ['counts.view', 'locations.view'] },
  { key: 'counts.approve', area: 'Stock counts', name: 'Approve stock counts', description: 'Put the stock right after a count, or ask for a recount. Never for a count of your own. Line managers decide about their own people without this.', module: 'counts', since: 5, from: ['inventory.adjust'], needs: ['counts.view'] },
  { key: 'counts.export', area: 'Stock counts', name: 'Save stock counts to a file', description: 'Download stock counts as an Excel or CSV file. Each download is recorded.', module: 'counts', since: 5, from: ['inventory.export'], needs: ['counts.view'] },

  { key: 'handovers.make', area: 'Chain of custody', name: 'Start handovers', description: 'Start a handover and enter the first count.', module: 'stock_records' },
  { key: 'handovers.check', area: 'Chain of custody', name: 'Check handovers', description: 'Enter the second, blind count.', module: 'stock_records' },
  { key: 'handovers.decide', area: 'Chain of custody', name: 'Settle counts that differ', description: 'Count the goods yourself when two people keep getting different figures. Your count decides, and the owners are told. Also have somebody else picked to check, or cancel such a handover.', module: 'stock_records', since: 7 },
  { key: 'chain.view', area: 'Chain of custody', name: 'View chain of custody', description: 'See where all goods are and what is missing (Goods matching), who held them at each step, and check that no record was changed.', module: 'inventory' },
  { key: 'chain.export', area: 'Chain of custody', name: 'Save goods matching to a file', description: 'Download where all goods are, and what is missing, as an Excel or CSV file. Each download is recorded.', module: 'inventory', since: 6, from: ['inventory.export'], needs: ['chain.view'] },

  { key: 'production.view', area: 'Production', name: 'View production', description: 'See production records.', module: 'production' },
  { key: 'production.record', area: 'Production', name: 'Record production', description: 'Record goods made and add them to stock.', module: 'production' },
  { key: 'production.void', area: 'Production', name: 'Void production', description: 'Undo a production record entered by mistake.', module: 'production', from: ['production.record'] },
  { key: 'recipes.view', area: 'Production', name: 'View recipes', description: 'See what each product is made of. Recipes can be a business secret, so nobody gets this by themselves.', module: 'production', since: 9 },
  { key: 'recipes.manage', area: 'Production', name: 'Write recipes', description: 'Write a recipe or change one. Somebody else approves it before production follows it.', module: 'production', since: 9, needs: ['recipes.view', 'products.view'] },
  { key: 'recipes.approve', area: 'Production', name: 'Approve recipes', description: 'Decide about recipes others wrote, stop using one, and hear when production used other amounts.', module: 'production', since: 9, needs: ['recipes.view'] },

  { key: 'vehicles.view', area: 'Vehicles', name: 'View vehicles', description: 'See vehicles, their documents and service history.', module: 'fleet' },
  { key: 'vehicles.manage', area: 'Vehicles', name: 'Add and edit vehicles', description: 'Add vehicles, change their details and mark them available or not.', module: 'fleet' },
  { key: 'vehicles.documents', area: 'Vehicles', name: 'Manage vehicle documents', description: 'Add and renew licences, insurance and roadworthiness papers.', module: 'fleet', from: ['vehicles.manage'] },
  { key: 'vehicles.maintenance', area: 'Vehicles', name: 'Manage maintenance', description: 'Plan services, record repairs and take a vehicle off the road.', module: 'fleet', from: ['vehicles.manage'] },
  { key: 'vehicles.retire', area: 'Vehicles', name: 'Retire vehicles', description: 'Take a vehicle out of use for good.', module: 'fleet', from: ['vehicles.manage'] },
  { key: 'vehicles.import', area: 'Vehicles', name: 'Import vehicles', description: 'Add many vehicles at once from a spreadsheet.', module: 'fleet', from: ['vehicles.manage'] },
  { key: 'vehicles.export', area: 'Vehicles', name: 'Save vehicles to a file', description: 'Download vehicles as an Excel or CSV file. Each download is recorded.', module: 'fleet', since: 3, needs: ['vehicles.view'] },

  { key: 'hires.view', area: 'Vehicles given out', name: 'View vehicles given out', description: 'See which driver or client has which vehicle, what they owe, what they paid and who is late.', module: 'hires', since: 19, needs: ['private.prices'] },
  { key: 'hires.manage', area: 'Vehicles given out', name: 'Give out vehicles and take them back', description: 'Give a vehicle to a paying driver or a client, change what they pay, and write down that it came back.', module: 'hires', since: 19, needs: ['hires.view', 'private.prices', 'vehicles.view'] },
  { key: 'hires.pay', area: 'Vehicles given out', name: 'Record payments for vehicles given out', description: 'Write down money that drivers and clients paid for a vehicle.', module: 'hires', since: 19, needs: ['hires.view', 'private.prices'] },
  { key: 'hires.forgive', area: 'Vehicles given out', name: 'Let off and take back payments', description: "Not ask for a payment day, or take back a payment recorded by mistake. The owners are told each time.", module: 'hires', since: 19, needs: ['hires.view', 'private.prices'] },
  { key: 'hires.export', area: 'Vehicles given out', name: 'Save vehicles given out to a file', description: 'Download who has which vehicle and what they owe as an Excel or CSV file. Each download is recorded.', module: 'hires', since: 19, needs: ['hires.view'] },

  { key: 'cash.view', area: 'Cash on delivery', name: 'View cash on delivery', description: 'See what each driver holds, what was given in, what is missing and what each client is owed.', module: 'cash', since: 20, needs: ['private.prices', 'shipments.view'] },
  { key: 'cash.receive', area: 'Cash on delivery', name: 'Take cash from drivers', description: 'Count the cash a driver gives in, and write down when they bring what was missing. Somebody else counts it again.', module: 'cash', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.confirm', area: 'Cash on delivery', name: 'Count cash a second time', description: 'Count cash after somebody else did, without seeing their number, and say whether a transfer is in the bank.', module: 'cash', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.payout', area: 'Cash on delivery', name: 'Pay clients what was collected', description: 'Write down that a client got the money collected for them.', module: 'cash', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.forgive', area: 'Cash on delivery', name: 'Let off missing cash and put amounts right', description: 'Not ask a driver for what is missing, change an amount typed wrong at the door, or take back a payment to a client. The owners are told each time.', module: 'cash', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.export', area: 'Cash on delivery', name: 'Save cash on delivery to a file', description: 'Download what was collected as an Excel or CSV file. Each download is recorded.', module: 'cash', since: 20, needs: ['cash.view'] },

  { key: 'drivers.view', area: 'Drivers', name: 'View drivers', description: 'See drivers, their licences and availability.', module: 'fleet' },
  { key: 'drivers.manage', area: 'Drivers', name: 'Add and edit drivers', description: 'Add drivers, change their details and mark them available or not.', module: 'fleet' },
  { key: 'drivers.suspend', area: 'Drivers', name: 'Suspend drivers', description: 'Stop a driver being given trips, or let them drive again.', module: 'fleet', from: ['drivers.manage'] },
  { key: 'drivers.deactivate', area: 'Drivers', name: 'Deactivate drivers', description: 'Take a driver off the list for good.', module: 'fleet', from: ['drivers.manage'] },
  { key: 'drivers.import', area: 'Drivers', name: 'Import drivers', description: 'Add many drivers at once from a spreadsheet.', module: 'fleet', from: ['drivers.manage'] },
  { key: 'drivers.export', area: 'Drivers', name: 'Save drivers to a file', description: 'Download drivers as an Excel or CSV file. Each download is recorded.', module: 'fleet', since: 3, needs: ['drivers.view'] },

  { key: 'costs.view', area: 'Delivery costs', name: 'View delivery costs', description: 'See what each delivery cost and the cost report.', module: 'costs' },
  { key: 'costs.record', area: 'Delivery costs', name: 'Record delivery costs', description: 'Add fuel, tolls, transport fees and other costs to a shipment.', module: 'costs' },
  { key: 'trips.money', area: 'Delivery costs', name: 'Give trip money and check receipts', description: "Write down money given to a driver, check each receipt and count what comes back. Never a receipt you wrote down yourself.", module: 'costs', since: 18, from: ['costs.record'], needs: ['costs.view', 'shipments.view'] },
  { key: 'costs.reverse', area: 'Delivery costs', name: 'Reverse delivery costs', description: 'Undo a cost entered by mistake.', module: 'costs' },
  { key: 'costs.types', area: 'Delivery costs', name: 'Manage cost types', description: 'Add to the list of cost types, such as fuel or tolls.', module: 'costs', from: ['costs.record'] },
  { key: 'costs.export', area: 'Delivery costs', name: 'Save delivery costs to a file', description: 'Download delivery costs as an Excel or CSV file. Each download is recorded.', module: 'costs', since: 3, needs: ['costs.view'] },

  { key: 'dashboard.view', area: 'Dashboard, analytics and reports', name: 'View the dashboard', description: "See the home screen with today's numbers.", module: 'reports', from: ['reports.view'] },
  { key: 'analytics.view', area: 'Dashboard, analytics and reports', name: 'View analytics', description: 'See business trends: orders, deliveries, on-time rate and costs over time.', module: 'analytics' },
  { key: 'analytics.sales', area: 'Dashboard, analytics and reports', name: 'See orders in analytics', description: 'Orders over time and by branch. Order value also needs "See prices and totals".', module: 'analytics', since: 3, from: ['analytics.view'], needs: ['analytics.view'] },
  { key: 'analytics.deliveries', area: 'Dashboard, analytics and reports', name: 'See deliveries in analytics', description: 'Deliveries over time, and who is on time or late: branches, drivers and transport companies.', module: 'analytics', since: 3, from: ['analytics.view'], needs: ['analytics.view'] },
  { key: 'analytics.costs', area: 'Dashboard, analytics and reports', name: 'See costs in analytics', description: 'What deliveries cost over time, and the cost of each one.', module: 'analytics', since: 3, from: ['analytics.view'], needs: ['analytics.view'] },
  { key: 'analytics.stock', area: 'Dashboard, analytics and reports', name: 'See stock and losses in analytics', description: 'What was made, bought, damaged and went missing, where and why. What that is worth also needs "See cost prices".', module: 'analytics', since: 12, from: ['chain.view', 'analytics.view'], needs: ['analytics.view'] },
  { key: 'analytics.figures', area: 'Dashboard, analytics and reports', name: 'Make own figures', description: 'Make, change and remove the business\'s own figures, worked out from the standard ones, such as delivery cost per delivery.', module: 'analytics', needs: ['analytics.view'] },
  { key: 'analytics.alerts', area: 'Dashboard, analytics and reports', name: 'Set own alerts', description: 'Be told when a figure goes above or below a number, or rises or falls, in the app and by email or SMS. Each person sets their own.', module: 'analytics', needs: ['analytics.view'] },
  { key: 'analytics.export', area: 'Dashboard, analytics and reports', name: 'Save analytics to a file', description: 'Download the figures as an Excel or CSV file: only the parts this role can see. Each download is recorded.', module: 'analytics', since: 3, needs: ['analytics.view'] },
  { key: 'reports.view', area: 'Dashboard, analytics and reports', name: 'View reports', description: 'Open the report tables.', module: 'reports' },
  { key: 'reports.export', area: 'Dashboard, analytics and reports', name: 'Download reports', description: 'Save reports as CSV or Excel files.', module: 'reports', from: ['reports.view'] },
  { key: 'reports.schedule', area: 'Dashboard, analytics and reports', name: 'Schedule reports', description: 'Have a list or report sent as a file every day, week or month, to yourself and colleagues. Each person gets only what they may download themselves.', module: 'reports' },

  { key: 'alerts.view', area: 'Notifications', name: 'View notifications', description: 'See what needs attention, on the bell and the Notifications page.', module: 'alerts' },
  { key: 'alerts.acknowledge', area: 'Notifications', name: 'Handle notifications', description: 'Take one on and close it when it is sorted out.', module: 'alerts' },
  { key: 'alerts.configure', area: 'Notifications', name: 'Change notification rules', description: 'Choose what raises a notification and when.', module: 'alerts' },

  { key: 'ai.ask', area: 'AI', name: 'Ask Atlas', description: 'Ask questions about the business in plain words. Answers hold only what this role may see anyway. With an AI connected, the question and the figures behind the answer go to it.', module: 'assistant', since: 13, from: ['analytics.view'] },
  { key: 'warnings.view', area: 'AI', name: 'See early warnings', description: 'What Atlas noticed in the records: losses that keep happening, rising costs, money never charged. Only the ones whose figures this role may see.', module: 'warnings', since: 13, from: ['analytics.view'] },
  { key: 'warnings.manage', area: 'AI', name: 'Close early warnings', description: 'Write what was found and close a warning, or let Atlas look again.', module: 'warnings', since: 13, from: ['analytics.view', 'losses.approve'], needs: ['warnings.view'] },
  { key: 'ai.orders', area: 'AI', name: 'Use AI orders', description: 'Turn customer messages into draft orders with AI.', module: 'ai_orders', from: ['ai.use'], needs: ['private.prices'] },
  { key: 'ai.paperwork', area: 'AI', name: 'Use AI paperwork', description: 'Read waybills, invoices and receipts with AI.', module: 'ai_paperwork', from: ['ai.use'] },

  { key: 'tasks.view', area: 'Tasks', name: "View everyone's tasks", description: 'See the tasks of everyone in your branches. Your own are always shown.', module: null },
  { key: 'tasks.manage', area: 'Tasks', name: 'Add and give tasks', description: 'Create tasks, give them to people and change them.', module: null },
  { key: 'tasks.delete', area: 'Tasks', name: 'Delete tasks', description: 'Remove a task for good.', module: null, from: ['tasks.manage'] },

  { key: 'processes.view', area: 'Processes', name: 'View processes', description: 'See every process, its steps and its counts, and the templates they follow.', module: 'plans' },
  { key: 'processes.manage', area: 'Processes', name: 'Create and change templates', description: 'Write the steps work should follow, or ask for a change. Somebody else approves it before it is used.', module: 'plans' },
  { key: 'processes.approve', area: 'Processes', name: 'Approve counts, steps and templates', description: "Agree with goods somebody else counted, check finished steps, and say yes or no to changes of a template.", module: 'plans' },
  { key: 'processes.start', area: 'Processes', name: 'Start and share processes', description: 'Write a new process, change it, join goods left over, share its progress with the customer, or cancel it.', module: 'plans' },
  { key: 'processes.update', area: 'Processes', name: 'Move processes along', description: 'Finish or skip steps, ask for goods to be moved, add orders and notes, and report problems.', module: 'plans' },
  { key: 'processes.open', area: 'Processes', name: 'Open processes', description: 'Look at a draft somebody else wrote and open it, so its goods can come in.', module: 'plans', since: 15, from: ['processes.start'], needs: ['processes.view'] },
  { key: 'processes.count', area: 'Processes', name: 'Count the goods of a process', description: 'Write down how many there are. They are not told how many there should be.', module: 'plans', since: 15, from: ['processes.update'], needs: ['processes.view'] },
  { key: 'processes.close', area: 'Processes', name: 'Close processes', description: 'End a process when everything was counted, hear about missing goods, and note when they were paid for.', module: 'plans', since: 15, from: ['processes.approve'], needs: ['processes.view'] },
  { key: 'processes.export', area: 'Processes', name: 'Save processes to a file', description: 'Download processes, and every count with its difference, as an Excel or CSV file. Each download is recorded.', module: 'plans', since: 11, needs: ['processes.view'] },

  { key: 'billing.view', area: 'Atlas bills', name: 'View Atlas bills', description: 'See what this business pays for Atlas, its invoices, and get told when one is due.', module: null, from: ['settings.manage'], since: 2 },
  { key: 'billing.pay', area: 'Atlas bills', name: 'Tell Atlas about a payment', description: 'Say an Atlas invoice was paid, with the date and reference.', module: null, from: ['settings.manage'], since: 2 },

  { key: 'support.use', area: 'Support', name: 'Contact Atlas support', description: 'Send Atlas a question or a problem, and read the replies to your own requests.', module: null },
  { key: 'support.all', area: 'Support', name: "See everyone's support requests", description: 'Read and reply to every request this business has sent to Atlas.', module: null },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const findPermission = (key: string) => PERMISSIONS.find((p) => p.key === key);

/** What kind of thing it lets a person do: the headings inside each area of a role. */
export type PermissionLevel = 'see' | 'change' | 'approve' | 'file';
const APPROVES = ['orders.confirm', 'transfers.confirm', 'handovers.check', 'handovers.decide', 'inventory.verify', 'processes.approve', 'processes.open', 'processes.close', 'leave.approve', 'counts.approve', 'losses.confirm', 'losses.approve', 'orders.discount', 'recipes.approve'];
export const levelOf = (key: string): PermissionLevel =>
  /\.(export|import)$/.test(key) ? 'file' : APPROVES.includes(key) ? 'approve' : key.startsWith('private.') || /\.(view|all|sales|deliveries|costs|stock|ask)$/.test(key) ? 'see' : 'change';

/** What a role saved at an older version should hold now. */
export function upgradePermissions(held: string[], version: number): string[] {
  const added = PERMISSIONS.filter((p) => (p.since ?? 1) > version && (p.from?.every((k) => held.includes(k)) || p.fromAny?.some((k) => held.includes(k)))).map((p) => p.key);
  return [...new Set([...held, ...added])].filter((k) => PERMISSION_KEYS.includes(k));
}

export const ADMIN_ROLE_NAME = 'Administrator';
