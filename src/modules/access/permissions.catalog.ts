/**
 * Every permission in Atlas, kept in code (it only changes when the product changes). A short list on purpose: a company with a few people in
 * the office ticks these, so a new button joins one of them rather than getting its own. Uploading files and asking Atlas for help need none.
 *
 * `name` is what people tick in a role; it also finishes "You don't have permission to ...".
 * `description` says in one line what it lets them do.
 * `was` names the older permissions it took over, its own older self included. A role gets the new one only when it held all of them, or one of
 * `enough` (for what only shows things). A role that held a part is not given more by itself: what it lacks waits on the role until somebody
 * who may change roles chooses (role-upgrade.ts). When you change the list again, raise PERMISSIONS_VERSION and give the new line `since`.
 */
export interface PermissionDef {
  key: string;
  area: string;
  name: string;
  description: string;
  was?: string[];
  /** One of these alone gives it: only for looking, never for what changes something. */
  enough?: string[];
  /** The version that took them over (default 28, when the list was made short). */
  since?: number;
  /** Useless or unsafe without these; ticking it in a role ticks them too. */
  needs?: string[];
}

/** Roles remember the version they were last brought up to. */
export const PERMISSIONS_VERSION = 28;

export const PERMISSIONS: PermissionDef[] = [
  { key: 'dashboard.view', area: 'Overview', name: 'See the dashboard and reports', description: "The home screen with today's numbers, and the report tables.", was: ['dashboard.view', 'reports.view'], enough: ['dashboard.view', 'reports.view'] },
  { key: 'ai.ask', area: 'Overview', name: 'Ask Atlas', description: 'Ask questions about the business in plain words. Answers hold only what this role may see anyway. The question and the figures behind the answer go to the AI service that is connected.' },
  { key: 'lists.export', area: 'Overview', name: 'Download lists', description: 'Save lists and reports as Excel or CSV files, only the ones this role can open. Each download is recorded.', was: ['employees.export', 'partners.export', 'invoices.export', 'shipments.export', 'vehicles.export', 'cash.export', 'drivers.export', 'reports.export'] },

  { key: 'shipments.view', area: 'Deliveries', name: 'See deliveries and notifications', description: 'Every delivery, how far it is, its proof and what needs attention.', was: ['shipments.view', 'chain.view', 'alerts.view'], enough: ['shipments.view'] },
  { key: 'shipments.manage', area: 'Deliveries', name: 'Add, edit and cancel deliveries', description: 'Create deliveries, change their details, and stop one that will not go out.', was: ['shipments.manage', 'shipments.cancel'], needs: ['shipments.view'] },
  { key: 'shipments.dispatch', area: 'Deliveries', name: 'Run deliveries', description: 'Choose the rider, send deliveries out, record how they ended, write to clients, mark zones on the map, and handle problems on the road. They also hear when a rider presses SOS.', was: ['shipments.dispatch', 'shipments.assign', 'shipments.deliver', 'pod.record', 'road.handle', 'road.zones', 'alerts.acknowledge', 'messages.send'], needs: ['shipments.view'] },
  { key: 'pod.nocode', area: 'Deliveries', name: 'Deliver without the code, and correct proof', description: "Close a delivery when the receiver can't give the code, or fix a mistake in a delivery record. The original is always kept, and the owners hear about a delivery without the code.", was: ['pod.nocode', 'pod.correct'], needs: ['shipments.view'] },

  { key: 'partners.view', area: 'Clients', name: 'See clients', description: 'Clients and their addresses.' },
  { key: 'partners.manage', area: 'Clients', name: 'Add and edit clients', description: 'Add clients one by one or from a spreadsheet, change their details, and stop using a client or bring them back.', was: ['partners.create', 'partners.edit', 'partners.deactivate', 'partners.import'], needs: ['partners.view'] },

  { key: 'fleet.view', area: 'Riders and vehicles', name: 'See riders and vehicles', description: 'Riders, vehicles, their papers and services, and where they are.', was: ['drivers.view', 'vehicles.view'], enough: ['drivers.view', 'vehicles.view'] },
  { key: 'fleet.manage', area: 'Riders and vehicles', name: 'Manage riders and vehicles', description: 'Add and change riders and vehicles, renew papers, record repairs, and take a rider or a vehicle out of use.', was: ['drivers.manage', 'drivers.suspend', 'drivers.deactivate', 'drivers.import', 'vehicles.manage', 'vehicles.documents', 'vehicles.maintenance', 'vehicles.retire', 'vehicles.import'], needs: ['fleet.view'] },

  { key: 'private.prices', area: 'Money', name: 'See prices and costs', description: 'What deliveries cost clients, money collected at the door, and what repairs cost. Without this the amounts are hidden everywhere.', was: ['private.prices', 'private.servicing'], enough: ['private.prices'] },
  { key: 'invoices.view', area: 'Money', name: 'See invoices', description: 'What clients owe, what they paid, and deliveries nobody invoiced yet.', needs: ['private.prices'] },
  { key: 'invoices.manage', area: 'Money', name: 'Make invoices and record payments', description: 'Make an invoice, send it to the client, and write down what they paid.', was: ['invoices.manage', 'payments.record'], needs: ['invoices.view', 'private.prices'] },
  { key: 'cash.view', area: 'Money', name: 'See cash', description: 'What each rider holds, what was given in, what is missing and what each client is owed.', needs: ['private.prices', 'shipments.view'] },
  { key: 'cash.receive', area: 'Money', name: 'Take cash from riders', description: 'Count the cash a rider gives in, and write down when they bring what was missing. Somebody else counts it again.', needs: ['cash.view', 'private.prices'] },
  { key: 'cash.confirm', area: 'Money', name: 'Count cash a second time', description: 'Count cash after somebody else did, without seeing their number, and say whether a transfer is in the bank.', needs: ['cash.view', 'private.prices'] },
  { key: 'cash.payout', area: 'Money', name: 'Pay clients and riders', description: 'Set how a rider is paid, and write down that a client or a rider got their money.', was: ['cash.payout', 'cash.riders'], needs: ['cash.view', 'private.prices'] },
  { key: 'money.correct', area: 'Money', name: 'Cancel, correct or let off money', description: 'Cancel an invoice, take back a payment, change an amount typed wrong at the door, or not ask a rider for what is missing. The owners are told when a payment or cash is changed.', was: ['invoices.void', 'payments.reverse', 'cash.forgive'], needs: ['private.prices'] },

  { key: 'private.contacts', area: 'Private details', name: 'See phones, emails and document numbers', description: 'Of clients, receivers, staff and riders. Without this they show as dots on every screen and in every file. People always see their own.', was: ['private.customers', 'private.staff', 'private.numbers'] },

  { key: 'employees.view', area: 'Company', name: 'See staff, roles and branches', description: 'Who works here, what each role allows, and the branches.', was: ['employees.view', 'roles.view', 'branches.view'], enough: ['employees.view'] },
  { key: 'employees.manage', area: 'Company', name: 'Add and edit staff', description: 'Invite people one by one or from a spreadsheet, change their details, and stop somebody signing in or let them back.', was: ['employees.invite', 'employees.edit', 'employees.deactivate', 'employees.import'], needs: ['employees.view'] },
  { key: 'roles.manage', area: 'Company', name: 'Make roles and give them to people', description: 'Choose what each role allows, who has it and in which branches. Give this only to people you trust with everything.', was: ['roles.manage', 'roles.assign', 'roles.delete'], needs: ['employees.view'] },
  { key: 'settings.view', area: 'Company', name: 'See settings and message templates', description: 'How the business is set up, the words of its messages, and which outside services are connected.', was: ['settings.view', 'templates.view', 'integrations.view'], enough: ['settings.view'] },
  { key: 'settings.manage', area: 'Company', name: 'Change settings', description: 'The rules for deliveries and money, the logo and colour, branches, message templates, lists, and what raises a notification. Also sending an own message to clients or staff.', was: ['settings.manage', 'settings.lists', 'appearance.manage', 'shipments.reasons', 'alerts.configure', 'branches.manage', 'branches.deactivate', 'templates.manage', 'templates.send'], needs: ['settings.view', 'employees.view'] },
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

/** A joined permission a role held only a part of. `had` and `lacks` are keys, old or new. */
export interface Waiting { key: string; had: string[]; lacks: string[] }

/** What a role saved at an older version holds now, and what waits for somebody to choose. Never more than it could do before. */
export function upgradePermissions(held: string[], version: number): { permissions: string[]; waiting: Waiting[] } {
  const joined = PERMISSIONS.filter((p) => p.was && (p.since ?? 28) > version);
  const gets = (p: PermissionDef) => (joined.includes(p) ? (p.enough ? p.enough.some((k) => held.includes(k)) : p.was!.every((k) => held.includes(k))) : held.includes(p.key));
  const now = new Set(PERMISSIONS.filter(gets).map((p) => p.key));
  // One that needs another which this role doesn't get waits too, or giving it would bring the other along unasked.
  for (let before = -1; before !== now.size; ) {
    before = now.size;
    for (const p of joined) if (now.has(p.key) && p.needs?.some((n) => !now.has(n))) now.delete(p.key);
  }
  const waiting = joined.filter((p) => !now.has(p.key) && p.was!.some((k) => held.includes(k)))
    .map((p) => ({ key: p.key, had: p.was!.filter((k) => held.includes(k)), lacks: [...p.was!.filter((k) => !held.includes(k)), ...(p.needs ?? []).filter((n) => !now.has(n) && !p.was!.includes(n))] }));
  return { permissions: PERMISSION_KEYS.filter((k) => now.has(k)), waiting };
}

/** These, and everything they are useless without. */
export function withNeeds(keys: string[]): string[] {
  const all = new Set(keys);
  for (const k of all) findPermission(k)?.needs?.forEach((n) => all.add(n));
  return PERMISSION_KEYS.filter((k) => all.has(k));
}

export const ADMIN_ROLE_NAME = 'Administrator';
