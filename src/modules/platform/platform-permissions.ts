/**
 * What the people who run Atlas may do, one line per permission. `name` also finishes "You don't have permission to ...".
 * Each area has a "view" that comes with the others: doing something on a screen needs seeing it.
 *
 * The first six roles are made from STARTER_ROLES once; after that they are ordinary roles to edit or delete.
 * Super admin is the exception: it always holds everything.
 *
 * When you add one, raise PLATFORM_PERMISSIONS_VERSION and give it `since`; with `from`, roles that held that one get it too, once.
 */
export interface PlatformPermission { key: string; area: string; name: string; description: string; since?: number; from?: string }

/** Roles remember the version they were last brought up to. */
export const PLATFORM_PERMISSIONS_VERSION = 7;

export const PLATFORM_PERMISSIONS: PlatformPermission[] = [
  { key: 'businesses.view', area: 'Businesses', name: 'View businesses', description: 'See every business, its plan, its limits and its people. Also the Overview.' },
  // No `from`: figures about a business's trade are for the roles that are given them.
  { key: 'businesses.analytics', area: 'Businesses', name: "View a business's analytics", description: 'See its health, order value, deliveries, costs, busiest people and which features it uses. Also its Analytics screen when inside it.', since: 2 },
  { key: 'businesses.create', area: 'Businesses', name: 'Bring in businesses', description: 'Add a new business and invite its first administrator.' },
  { key: 'businesses.setup', area: 'Businesses', name: 'Change packs, plan and limits', description: 'Decide which sector packs and plan a business has, its price and its limits.' },
  { key: 'businesses.people', area: 'Businesses', name: "Help a business's people sign in", description: 'Invite administrators, send new-password links and unlock accounts.' },
  { key: 'businesses.suspend', area: 'Businesses', name: 'Suspend and reactivate businesses', description: 'Lock everyone in a business out, or let them back in.' },
  { key: 'businesses.enter', area: 'Businesses', name: 'Go into a business to look', description: "Open a business's own screens and see its records, without changing anything." },
  { key: 'businesses.work', area: 'Businesses', name: 'Make changes inside a business', description: 'Do anything there that its own administrator can. Every change is recorded. Phones, prices and files need the two below.' },
  { key: 'businesses.private', area: 'Businesses', name: 'See private details inside a business', description: "Phones, emails, licence and tax numbers, prices and servicing costs in a business's own screens. Without this they show as dots.", since: 4 },
  { key: 'businesses.export', area: 'Businesses', name: "Save a business's lists to files", description: "Download a business's orders, stock, customers and other lists as Excel or CSV files. Each download is recorded.", since: 4 },

  { key: 'packs.view', area: 'Sector packs', name: 'View sector packs', description: 'See the packs and the features in each.' },
  { key: 'packs.manage', area: 'Sector packs', name: 'Manage sector packs', description: 'Make, change, order, retire and delete packs. A change can reach every business that has the pack.' },

  { key: 'plans.view', area: 'Plans', name: 'View plans', description: 'See the plans, their prices and limits.' },
  { key: 'plans.manage', area: 'Plans', name: 'Manage plans', description: 'Make, change, order, retire and delete plans, and set prices.' },

  { key: 'billing.view', area: 'Billing', name: 'View billing', description: 'See every invoice, what is owed, what came in, and get the bell when a business says it has paid.', since: 1, from: 'plans.manage' },
  { key: 'billing.record', area: 'Billing', name: 'Record payments', description: 'Mark money as received, and undo a payment recorded by mistake.', since: 1, from: 'plans.manage' },
  { key: 'billing.manage', area: 'Billing', name: 'Manage invoices and billing settings', description: 'Start and stop billing a business, make, change, send and cancel invoices, and set the bank account, tax and reminders.', since: 1, from: 'plans.manage' },

  { key: 'support.view', area: 'Support', name: 'View support requests', description: 'Read what businesses ask Atlas, and get the bell when one comes in.' },
  { key: 'support.reply', area: 'Support', name: 'Answer support requests', description: 'Reply as Atlas and mark requests as solved.' },

  { key: 'templates.view', area: 'Message templates', name: 'View message templates', description: 'See the words of every email Atlas sends to businesses, and what was sent by hand.', since: 6 },
  { key: 'templates.manage', area: 'Message templates', name: 'Design message templates', description: 'Write and design the emails Atlas sends, and the standard ones of businesses without their own.', since: 6 },
  { key: 'templates.send', area: 'Message templates', name: 'Write to businesses', description: 'Send a message to all or some businesses, now or on a chosen day. Each one is recorded.', since: 6 },

  { key: 'consent.view', area: 'Consent', name: 'View consent', description: 'See what people are asked to agree to, every version of it, and who agreed when.', since: 7 },
  { key: 'consent.manage', area: 'Consent', name: 'Write what people agree to', description: 'Put new terms, privacy words and other tick boxes in use. Everybody is asked again.', since: 7 },
  { key: 'consent.export', area: 'Consent', name: 'Save who agreed to a file', description: 'Download who agreed to what, and when, as an Excel or CSV file. Each download is recorded.', since: 7 },

  { key: 'activity.view', area: 'Activity', name: 'View platform activity', description: 'See what everyone who runs Atlas has done, and when.' },
  { key: 'activity.export', area: 'Activity', name: 'Export platform activity', description: 'Save the activity as an Excel or CSV file, with emails and internet addresses in it. Each export is recorded.', since: 3 },

  { key: 'team.view', area: 'Atlas team', name: 'View the team and roles', description: 'See who runs Atlas, their roles, and what each role allows.' },
  { key: 'team.manage', area: 'Atlas team', name: 'Manage the team', description: 'Add people, give them roles, reset their sign-in, and turn accounts off and on.' },
  { key: 'team.roles', area: 'Atlas team', name: 'Manage platform roles', description: 'Make, change and delete the roles people here can have.' },

  // The Atlas team's own staff management. Same keys as in a business. Leave, out of office and deciding about your own people need none of these.
  { key: 'staff.view', area: 'Atlas staff', name: 'View the staff directory', description: 'See departments and teams of Atlas, who reports to whom, and who is away.', since: 5, from: 'team.view' },
  { key: 'staff.manage', area: 'Atlas staff', name: 'Manage departments, teams and line managers', description: "Make departments and teams, and set each person's job, place and line manager.", since: 5, from: 'team.manage' },
  { key: 'staff.export', area: 'Atlas staff', name: 'Save the staff directory to a file', description: 'Download it as an Excel or CSV file. Each download is recorded.', since: 5 },
  { key: 'leave.view', area: 'Atlas leave', name: "View everyone's leave", description: 'See all leave requests, balances and the leave calendar of the Atlas team. Reasons stay with those who decide.', since: 5 },
  { key: 'leave.approve', area: 'Atlas leave', name: "Approve anyone's leave", description: 'Decide about leave of the whole Atlas team, never about your own.', since: 5 },
  { key: 'leave.setup', area: 'Atlas leave', name: 'Set up leave', description: 'Kinds of leave, days a year, working days and public holidays of the Atlas team.', since: 5 },
  { key: 'leave.export', area: 'Atlas leave', name: 'Save leave to a file', description: 'Download leave requests as an Excel or CSV file. Each download is recorded.', since: 5 },
];

export const PLATFORM_KEYS = PLATFORM_PERMISSIONS.map((p) => p.key);
export const platformPermissionName = (key: string) => PLATFORM_PERMISSIONS.find((p) => p.key === key)?.name.replace(/^./, (c) => c.toLowerCase()) ?? key;

/** The heading it goes under in a role. */
export const platformLevel = (key: string) => (key.endsWith('.export') ? 'file' : /\.(view|analytics|private|enter)$/.test(key) ? 'see' : 'change');

/** Adds what a choice can't do without: the "view" of its area, and going in for changing things inside. In the order of the list. */
export function withNeeds(keys: string[]): string[] {
  const all = new Set(keys.flatMap((k) => [k, `${k.split('.')[0]}.view`, ...(['businesses.work', 'businesses.private', 'businesses.export'].includes(k) ? ['businesses.enter'] : [])]));
  return PLATFORM_KEYS.filter((k) => all.has(k));
}

/** What a role saved at an older version should hold now. */
export function upgradePlatform(held: string[], version: number) {
  const added = PLATFORM_PERMISSIONS.filter((p) => (p.since ?? 0) > version && p.from && held.includes(p.from)).map((p) => p.key);
  return withNeeds([...held, ...added]);
}

export const SUPER_ADMIN = 'Super admin';
/** `since`: Atlases that were set up earlier get the role too, once. */
export const STARTER_ROLES: { name: string; description: string; permissions: string[]; since?: number }[] = [
  { name: 'Finance', description: 'Plans, invoices and payments, and suspending businesses that have not paid.', permissions: ['businesses.view', 'businesses.setup', 'businesses.suspend', 'packs.view', 'plans.view', 'plans.manage', 'billing.view', 'billing.record', 'billing.manage'] },
  { name: 'Support', description: 'Answers businesses, helps people sign in and looks inside without changing anything.', permissions: ['businesses.view', 'businesses.people', 'businesses.enter', 'support.view', 'support.reply'] },
  { name: 'Onboarding', description: 'Brings businesses in and sets them up.', permissions: ['businesses.view', 'businesses.create', 'businesses.setup', 'businesses.people', 'businesses.enter', 'businesses.work', 'packs.view', 'plans.view', 'support.view'] },
  { name: 'IT person', description: 'Looks after sign-ins, the Atlas team and technical questions. No money, prices or private details.', since: 4, permissions: ['businesses.view', 'businesses.people', 'businesses.enter', 'support.view', 'support.reply', 'activity.view', 'team.view', 'team.manage'] },
  { name: 'Viewer', description: 'Sees the platform screens and changes nothing.', permissions: PLATFORM_KEYS.filter((k) => k.endsWith('.view')) },
];
