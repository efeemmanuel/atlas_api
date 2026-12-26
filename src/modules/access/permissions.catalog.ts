/**
 * Every permission in Atlas, kept in code (it only changes when the product changes).
 *
 * `name` is what people tick in a role; it also finishes "You don't have permission to ...".
 * `description` says in one line what it lets them do.
 * `from` is for a permission that was split off older ones: roles that held all of them get it too,
 * once, so nobody loses anything (AccessService.upgradeRoles). When you split again, raise
 * PERMISSIONS_VERSION and give the new lines `since`. A new permission without `from` starts unticked.
 */
export interface PermissionDef {
  key: string;
  area: string;
  name: string;
  description: string;
  from?: string[];
  /** The same, for roles that held at least one of these. */
  fromAny?: string[];
  /** Useless or unsafe without these; ticking it in a role ticks them too. */
  needs?: string[];
  /** The version that added it (default 1). */
  since?: number;
}

/** Roles remember the version they were last brought up to. */
export const PERMISSIONS_VERSION = 26;

export const PERMISSIONS: PermissionDef[] = [
  { key: 'settings.view', area: 'Settings', name: 'View business settings', description: 'See the business profile, regional settings and plan.' },
  { key: 'settings.manage', area: 'Settings', name: 'Change business settings', description: 'Edit the business name, contacts, currency, time zone, and the rules for deliveries and money.' },
  { key: 'settings.lists', area: 'Settings', name: 'Manage lists', description: 'Add and edit the lists people pick from, such as vehicle document types.', from: ['settings.manage'] },
  { key: 'appearance.manage', area: 'Settings', name: 'Change the look of the app', description: 'Set the brand colour and logo for everyone in the business.', from: ['settings.manage'] },
  { key: 'files.upload', area: 'Settings', name: 'Upload files', description: 'Attach photos, receipts and documents.' },

  { key: 'templates.view', area: 'Message templates', name: 'View message templates', description: 'See the words of every email and SMS Atlas sends for the business, and what was sent by hand.', from: ['settings.manage'], since: 16 },
  { key: 'templates.manage', area: 'Message templates', name: 'Design message templates', description: 'Write and design emails and SMS, choose which one goes out, and try them. Owners are told when words to clients and receivers change.', from: ['settings.manage'], since: 16, needs: ['templates.view'] },
  { key: 'templates.send', area: 'Message templates', name: 'Send own messages', description: 'Send a message somebody wrote to clients or colleagues, now or on a chosen day. Each one is recorded.', from: ['settings.manage'], since: 16, needs: ['templates.view'] },

  { key: 'integrations.view', area: 'Integrations', name: 'View integrations', description: 'See which outside services are connected and whether they are working. Keys are never shown.', from: ['integrations.manage'] },
  { key: 'integrations.manage', area: 'Integrations', name: 'Manage integrations', description: 'Connect, test, switch off and remove email, SMS, file storage and AI services.' },

  { key: 'branches.view', area: 'Branches', name: 'View branches', description: 'See the list of branches and their details.' },
  { key: 'branches.manage', area: 'Branches', name: 'Add and edit branches', description: 'Create branches and change their details.' },
  { key: 'branches.deactivate', area: 'Branches', name: 'Open and close branches', description: 'Deactivate a branch, or bring it back.', from: ['branches.manage'] },

  { key: 'employees.view', area: 'Employees', name: 'View employees', description: 'See employees and pending invitations.' },
  { key: 'employees.invite', area: 'Employees', name: 'Invite employees', description: 'Invite or add people, and resend or cancel invitations.' },
  { key: 'employees.edit', area: 'Employees', name: 'Edit employees', description: "Change a person's name, phone and other details." },
  { key: 'employees.deactivate', area: 'Employees', name: 'Deactivate employees', description: 'Stop a person signing in, or let them back in.' },
  { key: 'employees.import', area: 'Employees', name: 'Import employees', description: 'Add or deactivate many people at once from a spreadsheet.', from: ['employees.invite', 'employees.deactivate'] },
  { key: 'employees.export', area: 'Employees', name: 'Save employees to a file', description: 'Download employees as an Excel or CSV file. Each download is recorded.', since: 3, needs: ['employees.view'] },

  { key: 'roles.view', area: 'Roles', name: 'View roles', description: 'See the roles and what each one allows.' },
  { key: 'roles.manage', area: 'Roles', name: 'Create and edit roles', description: 'Make roles and choose what they allow. Give this only to people you trust with everything.' },
  { key: 'roles.assign', area: 'Roles', name: 'Give roles to people', description: 'Choose which roles a person has and the branches they apply to.', from: ['roles.manage'] },
  { key: 'roles.delete', area: 'Roles', name: 'Delete roles', description: 'Remove a role nobody is using.', from: ['roles.manage'] },

  // Whoever doesn't hold these gets dots (or nothing) instead, everywhere: private-details.ts.
  { key: 'private.customers', area: 'Private details', name: "See clients' and receivers' phones and emails", description: 'Without this they show as dots on every screen and in every file, also on deliveries.', since: 3, fromAny: ['partners.view', 'shipments.view', 'chain.view'] },
  { key: 'private.staff', area: 'Private details', name: "See staff and riders' phones and emails", description: 'Without this they show as dots, emergency contacts too. People always see their own.', since: 3, fromAny: ['employees.view', 'drivers.view', 'shipments.view'] },
  { key: 'private.numbers', area: 'Private details', name: 'See licence, tax and document numbers', description: "Riders' licences, tax numbers of clients, and vehicle papers. Expiry dates always show.", since: 3, fromAny: ['partners.view', 'drivers.view', 'vehicles.view'] },
  { key: 'private.prices', area: 'Private details', name: 'See prices and totals', description: 'What deliveries cost clients, and money collected at the door.', since: 3, fromAny: ['dashboard.view'] },
  { key: 'private.servicing', area: 'Private details', name: 'See what servicing cost', description: 'The cost of each service and repair on a vehicle.', since: 3, fromAny: ['vehicles.view', 'vehicles.maintenance'] },

  { key: 'partners.view', area: 'Clients', name: 'View clients', description: 'See clients and their addresses.' },
  { key: 'partners.create', area: 'Clients', name: 'Add clients', description: 'Create new clients.' },
  { key: 'partners.edit', area: 'Clients', name: 'Edit clients', description: 'Change their details and addresses.' },
  { key: 'partners.deactivate', area: 'Clients', name: 'Deactivate clients', description: 'Stop a client being used, or bring them back.', from: ['partners.edit'] },
  { key: 'partners.import', area: 'Clients', name: 'Import clients', description: 'Add many at once from a spreadsheet.', from: ['partners.create'] },
  { key: 'partners.export', area: 'Clients', name: 'Save clients to a file', description: 'Download clients as an Excel or CSV file. Each download is recorded.', since: 3, needs: ['partners.view'] },

  { key: 'invoices.view', area: 'Invoices and payments', name: 'View invoices and payments', description: 'See what clients owe, what they paid, and deliveries nobody invoiced yet.', since: 10, needs: ['private.prices'] },
  { key: 'invoices.manage', area: 'Invoices and payments', name: 'Make and send invoices', description: 'Make an invoice for deliveries or a service and send it to the client.', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'invoices.void', area: 'Invoices and payments', name: 'Cancel invoices', description: 'Cancel an invoice nothing was paid on, with a reason.', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'payments.record', area: 'Invoices and payments', name: 'Record payments', description: 'Write down money that clients paid.', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'payments.reverse', area: 'Invoices and payments', name: 'Reverse payments', description: 'Take back a payment recorded by mistake. The owners are told each time.', since: 10, needs: ['invoices.view', 'private.prices'] },
  { key: 'invoices.export', area: 'Invoices and payments', name: 'Save invoices to a file', description: 'Download invoices as an Excel or CSV file. Each download is recorded.', since: 10, needs: ['invoices.view'] },

  { key: 'shipments.view', area: 'Deliveries', name: 'View deliveries', description: 'See deliveries, their progress and proof of delivery.' },
  { key: 'shipments.manage', area: 'Deliveries', name: 'Create and edit deliveries', description: 'Add deliveries and change their details.' },
  { key: 'shipments.assign', area: 'Deliveries', name: 'Assign riders and vehicles', description: 'Choose who carries a delivery: a rider and vehicle, or somebody from outside.', from: ['shipments.manage'] },
  { key: 'shipments.dispatch', area: 'Deliveries', name: 'Send deliveries out', description: 'Mark a delivery ready, dispatched and on the road.', from: ['shipments.manage'] },
  { key: 'shipments.deliver', area: 'Deliveries', name: 'Record delivery results', description: 'Mark a delivery delivered, failed, retried or returned, and note delays.', from: ['shipments.manage'] },
  { key: 'shipments.cancel', area: 'Deliveries', name: 'Cancel deliveries', description: 'Stop a delivery that will not go out.', from: ['shipments.manage'] },
  { key: 'shipments.reasons', area: 'Deliveries', name: 'Manage delivery reasons', description: 'Add to the list of reasons for failed and late deliveries.', from: ['shipments.manage'] },
  { key: 'messages.send', area: 'Deliveries', name: 'Write to clients and colleagues', description: 'Send a message about a delivery: to the client by WhatsApp, email or SMS, or to a colleague in Atlas.', since: 17, from: ['pod.record'], needs: ['shipments.view'] },
  { key: 'road.handle', area: 'Deliveries', name: 'Handle problems on the road', description: 'Write down what was done about a long stop, a detour, a breakdown or an SOS. They also hear when a rider presses SOS.', since: 17, from: ['shipments.dispatch'], needs: ['shipments.view'] },
  { key: 'road.zones', area: 'Deliveries', name: 'Manage zones on the map', description: 'Mark places and danger areas, and choose who hears when a vehicle gets there.', since: 17, from: ['shipments.manage'], needs: ['vehicles.view'] },
  { key: 'shipments.export', area: 'Deliveries', name: 'Save deliveries to a file', description: 'Download deliveries as an Excel or CSV file. Each download is recorded.', since: 3, needs: ['shipments.view'] },

  { key: 'pod.record', area: 'Proof of delivery', name: 'Send delivery links', description: 'Create the links riders and receivers use to confirm loading and delivery.' },
  { key: 'pod.nocode', area: 'Proof of delivery', name: 'Deliver without the code', description: "Close a delivery when the receiver can't give the code. It needs a reason, and the client (or the receiver, when you tell them directly) and the owners are told.", since: 8, needs: ['shipments.view'] },
  { key: 'pod.correct', area: 'Proof of delivery', name: 'Correct proof of delivery', description: 'Fix a mistake in a delivery record. The original is always kept.', from: ['pod.record'] },

  { key: 'chain.view', area: 'Proof of delivery', name: 'Check that no record was changed', description: 'Every delivery record is chained to the one before it, so a change afterwards shows.' },

  { key: 'vehicles.view', area: 'Vehicles', name: 'View vehicles', description: 'See vehicles, their documents and service history.' },
  { key: 'vehicles.manage', area: 'Vehicles', name: 'Add and edit vehicles', description: 'Add vehicles, change their details and mark them available or not.' },
  { key: 'vehicles.documents', area: 'Vehicles', name: 'Manage vehicle documents', description: 'Add and renew licences, insurance and roadworthiness papers.', from: ['vehicles.manage'] },
  { key: 'vehicles.maintenance', area: 'Vehicles', name: 'Manage maintenance', description: 'Plan services, record repairs and take a vehicle off the road.', from: ['vehicles.manage'] },
  { key: 'vehicles.retire', area: 'Vehicles', name: 'Retire vehicles', description: 'Take a vehicle out of use for good.', from: ['vehicles.manage'] },
  { key: 'vehicles.import', area: 'Vehicles', name: 'Import vehicles', description: 'Add many vehicles at once from a spreadsheet.', from: ['vehicles.manage'] },
  { key: 'vehicles.export', area: 'Vehicles', name: 'Save vehicles to a file', description: 'Download vehicles as an Excel or CSV file. Each download is recorded.', since: 3, needs: ['vehicles.view'] },

  { key: 'cash.view', area: 'Cash on delivery', name: 'View cash on delivery', description: 'See what each rider holds, what was given in, what is missing and what each client is owed.', since: 20, needs: ['private.prices', 'shipments.view'] },
  { key: 'cash.receive', area: 'Cash on delivery', name: 'Take cash from riders', description: 'Count the cash a rider gives in, and write down when they bring what was missing. Somebody else counts it again.', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.confirm', area: 'Cash on delivery', name: 'Count cash a second time', description: 'Count cash after somebody else did, without seeing their number, and say whether a transfer is in the bank.', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.payout', area: 'Cash on delivery', name: 'Pay clients what was collected', description: 'Write down that a client got the money collected for them.', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.riders', area: 'Cash on delivery', name: 'Pay riders', description: 'See what riders earn for their deliveries, set how a rider is paid, and write down that they were paid.', since: 25, from: ['cash.payout'], needs: ['cash.view', 'private.prices'] },
  { key: 'cash.forgive', area: 'Cash on delivery', name: 'Let off missing cash and put amounts right', description: 'Not ask a rider for what is missing, change an amount typed wrong at the door, or take back a payment to a client or a rider. The owners are told each time.', since: 20, needs: ['cash.view', 'private.prices'] },
  { key: 'cash.export', area: 'Cash on delivery', name: 'Save cash on delivery to a file', description: 'Download what was collected as an Excel or CSV file. Each download is recorded.', since: 20, needs: ['cash.view'] },

  { key: 'drivers.view', area: 'Riders', name: 'View riders', description: 'See riders, their licences and availability.' },
  { key: 'drivers.manage', area: 'Riders', name: 'Add and edit riders', description: 'Add riders, change their details and mark them available or not.' },
  { key: 'drivers.suspend', area: 'Riders', name: 'Suspend riders', description: 'Stop a rider being given trips, or let them drive again.', from: ['drivers.manage'] },
  { key: 'drivers.deactivate', area: 'Riders', name: 'Deactivate riders', description: 'Take a rider off the list for good.', from: ['drivers.manage'] },
  { key: 'drivers.import', area: 'Riders', name: 'Import riders', description: 'Add many riders at once from a spreadsheet.', from: ['drivers.manage'] },
  { key: 'drivers.export', area: 'Riders', name: 'Save riders to a file', description: 'Download riders as an Excel or CSV file. Each download is recorded.', since: 3, needs: ['drivers.view'] },

  { key: 'dashboard.view', area: 'Dashboard and reports', name: 'View the dashboard', description: "See the home screen with today's numbers.", from: ['reports.view'] },
  { key: 'reports.view', area: 'Dashboard and reports', name: 'View reports', description: 'Open the report tables.' },
  { key: 'ai.ask', area: 'Dashboard and reports', name: 'Ask Atlas', description: 'Ask questions about the business in plain words. Answers hold only what this role may see anyway. The question and the figures behind the answer go to the AI service that is connected.', since: 26 },
  { key: 'reports.export', area: 'Dashboard and reports', name: 'Download reports', description: 'Save reports as CSV or Excel files.', from: ['reports.view'] },

  { key: 'alerts.view', area: 'Notifications', name: 'View notifications', description: 'See what needs attention, on the bell and the Notifications page.' },
  { key: 'alerts.acknowledge', area: 'Notifications', name: 'Handle notifications', description: 'Take one on and close it when it is sorted out.' },
  { key: 'alerts.configure', area: 'Notifications', name: 'Change notification rules', description: 'Choose what raises a notification and when.' },

  { key: 'billing.view', area: 'Atlas bills', name: 'View Atlas bills', description: 'See what this business pays for Atlas, its invoices, and get told when one is due.', from: ['settings.manage'], since: 2 },
  { key: 'billing.pay', area: 'Atlas bills', name: 'Tell Atlas about a payment', description: 'Say an Atlas invoice was paid, with the date and reference.', from: ['settings.manage'], since: 2 },

  { key: 'support.use', area: 'Support', name: 'Contact Atlas support', description: 'Send Atlas a question or a problem, and read the replies to your own requests.' },
  { key: 'support.all', area: 'Support', name: "See everyone's support requests", description: 'Read and reply to every request this business has sent to Atlas.' },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const findPermission = (key: string) => PERMISSIONS.find((p) => p.key === key);

/** What kind of thing it lets a person do: the headings inside each area of a role. */
export type PermissionLevel = 'see' | 'change' | 'approve' | 'file';
const APPROVES = ['cash.confirm'];
export const levelOf = (key: string): PermissionLevel =>
  /\.(export|import)$/.test(key) ? 'file' : APPROVES.includes(key) ? 'approve' : key.startsWith('private.') || /\.(view|all)$/.test(key) ? 'see' : 'change';

/** What a role saved at an older version should hold now. */
export function upgradePermissions(held: string[], version: number): string[] {
  const added = PERMISSIONS.filter((p) => (p.since ?? 1) > version && (p.from?.every((k) => held.includes(k)) || p.fromAny?.some((k) => held.includes(k)))).map((p) => p.key);
  return [...new Set([...held, ...added])].filter((k) => PERMISSION_KEYS.includes(k));
}

export const ADMIN_ROLE_NAME = 'Administrator';
