/**
 * Every permission in Atlas, kept in code (it only changes when the product changes). A short list on purpose: a company with a few people in
 * the office ticks these, so a new button joins one of them rather than getting its own. Uploading files and asking Atlas for help need none.
 *
 * `name` is what people tick in a role; it also finishes "You don't have permission to ...".
 * `description` says in one line what it lets them do.
 * `was` names older permissions it took over: roles that held any of them get it, once, so nobody loses anything
 * (AccessService.upgradeRoles). When you change the list again, raise PERMISSIONS_VERSION and give the new line `since`.
 */
export interface PermissionDef {
  key: string;
  area: string;
  name: string;
  description: string;
  was?: string[];
  /** The version that took them over (default 27, when the list was made short). */
  since?: number;
  /** Useless or unsafe without these; ticking it in a role ticks them too. */
  needs?: string[];
}

/** Roles remember the version they were last brought up to. */
export const PERMISSIONS_VERSION = 27;

export const PERMISSIONS: PermissionDef[] = [
  { key: 'dashboard.view', area: 'Overview', name: 'See the dashboard and reports', description: "The home screen with today's numbers, and the report tables.", was: ['reports.view'] },
  { key: 'ai.ask', area: 'Overview', name: 'Ask Atlas', description: 'Ask questions about the business in plain words. Answers hold only what this role may see anyway. The question and the figures behind the answer go to the AI service that is connected.' },
  { key: 'lists.export', area: 'Overview', name: 'Download lists', description: 'Save lists and reports as Excel or CSV files, only the ones this role can open. Each download is recorded.', was: ['employees.export', 'partners.export', 'invoices.export', 'shipments.export', 'vehicles.export', 'cash.export', 'drivers.export', 'reports.export'] },

  { key: 'shipments.view', area: 'Deliveries', name: 'See deliveries and notifications', description: 'Every delivery, how far it is, its proof and what needs attention.', was: ['chain.view', 'alerts.view'] },
  { key: 'shipments.manage', area: 'Deliveries', name: 'Add, edit and cancel deliveries', description: 'Create deliveries, change their details, and stop one that will not go out.', was: ['shipments.cancel'], needs: ['shipments.view'] },
  { key: 'shipments.dispatch', area: 'Deliveries', name: 'Run deliveries', description: 'Choose the rider, send deliveries out, record how they ended, write to clients, mark zones on the map, and handle problems on the road. They also hear when a rider presses SOS.', was: ['shipments.assign', 'shipments.deliver', 'pod.record', 'road.handle', 'road.zones', 'alerts.acknowledge', 'messages.send'], needs: ['shipments.view'] },
  { key: 'pod.nocode', area: 'Deliveries', name: 'Deliver without the code, and correct proof', description: "Close a delivery when the receiver can't give the code, or fix a mistake in a delivery record. The original is always kept, and the owners hear about a delivery without the code.", was: ['pod.correct'], needs: ['shipments.view'] },

  { key: 'partners.view', area: 'Clients', name: 'See clients', description: 'Clients and their addresses.' },
  { key: 'partners.manage', area: 'Clients', name: 'Add and edit clients', description: 'Add clients one by one or from a spreadsheet, change their details, and stop using a client or bring them back.', was: ['partners.create', 'partners.edit', 'partners.deactivate', 'partners.import'], needs: ['partners.view'] },

  { key: 'fleet.view', area: 'Riders and vehicles', name: 'See riders and vehicles', description: 'Riders, vehicles, their papers and services, and where they are.', was: ['drivers.view', 'vehicles.view'] },
  { key: 'fleet.manage', area: 'Riders and vehicles', name: 'Manage riders and vehicles', description: 'Add and change riders and vehicles, renew papers, record repairs, and take a rider or a vehicle out of use.', was: ['drivers.manage', 'drivers.suspend', 'drivers.deactivate', 'drivers.import', 'vehicles.manage', 'vehicles.documents', 'vehicles.maintenance', 'vehicles.retire', 'vehicles.import'], needs: ['fleet.view'] },

  { key: 'private.prices', area: 'Money', name: 'See prices and costs', description: 'What deliveries cost clients, money collected at the door, and what repairs cost. Without this the amounts are hidden everywhere.', was: ['private.servicing'] },
  { key: 'invoices.view', area: 'Money', name: 'See invoices', description: 'What clients owe, what they paid, and deliveries nobody invoiced yet.', needs: ['private.prices'] },
  { key: 'invoices.manage', area: 'Money', name: 'Make invoices and record payments', description: 'Make an invoice, send it to the client, and write down what they paid.', was: ['payments.record'], needs: ['invoices.view', 'private.prices'] },
  { key: 'cash.view', area: 'Money', name: 'See cash', description: 'What each rider holds, what was given in, what is missing and what each client is owed.', needs: ['private.prices', 'shipments.view'] },
  { key: 'cash.receive', area: 'Money', name: 'Take cash from riders', description: 'Count the cash a rider gives in, and write down when they bring what was missing. Somebody else counts it again.', needs: ['cash.view', 'private.prices'] },
  { key: 'cash.confirm', area: 'Money', name: 'Count cash a second time', description: 'Count cash after somebody else did, without seeing their number, and say whether a transfer is in the bank.', needs: ['cash.view', 'private.prices'] },
  { key: 'cash.payout', area: 'Money', name: 'Pay clients and riders', description: 'Set how a rider is paid, and write down that a client or a rider got their money.', was: ['cash.riders'], needs: ['cash.view', 'private.prices'] },
  { key: 'money.correct', area: 'Money', name: 'Cancel, correct or let off money', description: 'Cancel an invoice, take back a payment, change an amount typed wrong at the door, or not ask a rider for what is missing. The owners are told when a payment or cash is changed.', was: ['invoices.void', 'payments.reverse', 'cash.forgive'], needs: ['private.prices'] },

  { key: 'private.contacts', area: 'Private details', name: 'See phones, emails and document numbers', description: 'Of clients, receivers, staff and riders. Without this they show as dots on every screen and in every file. People always see their own.', was: ['private.customers', 'private.staff', 'private.numbers'] },

  { key: 'employees.view', area: 'Company', name: 'See staff, roles and branches', description: 'Who works here, what each role allows, and the branches.', was: ['roles.view', 'branches.view'] },
  { key: 'employees.manage', area: 'Company', name: 'Add and edit staff', description: 'Invite people one by one or from a spreadsheet, change their details, and stop somebody signing in or let them back.', was: ['employees.invite', 'employees.edit', 'employees.deactivate', 'employees.import'], needs: ['employees.view'] },
  { key: 'roles.manage', area: 'Company', name: 'Make roles and give them to people', description: 'Choose what each role allows, who has it and in which branches. Give this only to people you trust with everything.', was: ['roles.assign', 'roles.delete'], needs: ['employees.view'] },
  { key: 'settings.view', area: 'Company', name: 'See settings and message templates', description: 'How the business is set up, the words of its messages, and which outside services are connected.', was: ['templates.view', 'integrations.view'] },
  { key: 'settings.manage', area: 'Company', name: 'Change settings', description: 'The rules for deliveries and money, the logo and colour, branches, message templates, lists, and what raises a notification. Also sending an own message to clients or staff.', was: ['settings.lists', 'appearance.manage', 'shipments.reasons', 'alerts.configure', 'branches.manage', 'branches.deactivate', 'templates.manage', 'templates.send'], needs: ['settings.view', 'employees.view'] },
  { key: 'integrations.manage', area: 'Company', name: 'Connect outside services', description: 'Connect, test, switch off and remove email, SMS, file storage and AI services.', needs: ['settings.view'] },
  { key: 'billing.manage', area: 'Company', name: "Handle the Atlas plan and everyone's support requests", description: 'See what the business pays for Atlas, say when a bill is paid, and read and answer every support request, not only their own.', was: ['billing.view', 'billing.pay', 'support.all'] },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const findPermission = (key: string) => PERMISSIONS.find((p) => p.key === key);

/** What kind of thing it lets a person do: the headings inside each area of a role. */
export type PermissionLevel = 'see' | 'change' | 'approve' | 'file';
const APPROVES = ['cash.confirm'];
export const levelOf = (key: string): PermissionLevel =>
  key.endsWith('.export') ? 'file' : APPROVES.includes(key) ? 'approve' : key.startsWith('private.') || key.endsWith('.view') ? 'see' : 'change';

/** What a role saved at an older version should hold now. */
export function upgradePermissions(held: string[], version: number): string[] {
  const now = PERMISSIONS.filter((p) => held.includes(p.key) || ((p.since ?? 27) > version && p.was?.some((k) => held.includes(k))));
  const all = new Set(now.flatMap((p) => [p.key, ...(p.needs ?? [])]));
  for (const k of all) findPermission(k)?.needs?.forEach((n) => all.add(n));
  return PERMISSION_KEYS.filter((k) => all.has(k));
}

export const ADMIN_ROLE_NAME = 'Administrator';
