/**
 * What the people who run Atlas may do, one line per permission. `name` also finishes "You don't have permission to ...".
 * Each area has a "view" that comes with the others: doing something on a screen needs seeing it.
 *
 * The first five roles are made from STARTER_ROLES once; after that they are ordinary roles to edit or delete.
 * Super admin is the exception: it always holds everything.
 */
export interface PlatformPermission { key: string; area: string; name: string; description: string }

export const PLATFORM_PERMISSIONS: PlatformPermission[] = [
  { key: 'businesses.view', area: 'Businesses', name: 'View businesses', description: 'See every business, how it is doing, its plan and its people. Also the Overview.' },
  { key: 'businesses.create', area: 'Businesses', name: 'Bring in businesses', description: 'Add a new business and invite its first administrator.' },
  { key: 'businesses.setup', area: 'Businesses', name: 'Change packs, plan and limits', description: 'Decide which sector packs and plan a business has, its price and its limits.' },
  { key: 'businesses.people', area: 'Businesses', name: "Help a business's people sign in", description: 'Invite administrators, send new-password links and unlock accounts.' },
  { key: 'businesses.suspend', area: 'Businesses', name: 'Suspend and reactivate businesses', description: 'Lock everyone in a business out, or let them back in.' },
  { key: 'businesses.enter', area: 'Businesses', name: 'Go into a business to look', description: "Open a business's own screens and see its records, without changing anything." },
  { key: 'businesses.work', area: 'Businesses', name: 'Make changes inside a business', description: 'Do anything there that its own administrator can. Every change is recorded.' },

  { key: 'packs.view', area: 'Sector packs', name: 'View sector packs', description: 'See the packs and the features in each.' },
  { key: 'packs.manage', area: 'Sector packs', name: 'Manage sector packs', description: 'Make, change, order, retire and delete packs. A change can reach every business that has the pack.' },

  { key: 'plans.view', area: 'Plans', name: 'View plans', description: 'See the plans, their prices and limits.' },
  { key: 'plans.manage', area: 'Plans', name: 'Manage plans', description: 'Make, change, order, retire and delete plans, and set prices.' },

  { key: 'support.view', area: 'Support', name: 'View support requests', description: 'Read what businesses ask Atlas, and get the bell when one comes in.' },
  { key: 'support.reply', area: 'Support', name: 'Answer support requests', description: 'Reply as Atlas and mark requests as solved.' },

  { key: 'activity.view', area: 'Activity', name: 'View platform activity', description: 'See what everyone who runs Atlas has done, and when.' },

  { key: 'team.view', area: 'Atlas team', name: 'View the team and roles', description: 'See who runs Atlas, their roles, and what each role allows.' },
  { key: 'team.manage', area: 'Atlas team', name: 'Manage the team', description: 'Add people, give them roles, reset their sign-in, and turn accounts off and on.' },
  { key: 'team.roles', area: 'Atlas team', name: 'Manage platform roles', description: 'Make, change and delete the roles people here can have.' },
];

export const PLATFORM_KEYS = PLATFORM_PERMISSIONS.map((p) => p.key);
export const platformPermissionName = (key: string) => PLATFORM_PERMISSIONS.find((p) => p.key === key)?.name.replace(/^./, (c) => c.toLowerCase()) ?? key;

/** Adds what a choice can't do without: the "view" of its area, and going in for changing things inside. In the order of the list. */
export function withNeeds(keys: string[]): string[] {
  const all = new Set(keys.flatMap((k) => [k, `${k.split('.')[0]}.view`, ...(k === 'businesses.work' ? ['businesses.enter'] : [])]));
  return PLATFORM_KEYS.filter((k) => all.has(k));
}

export const SUPER_ADMIN = 'Super admin';
export const STARTER_ROLES: { name: string; description: string; permissions: string[] }[] = [
  { name: 'Finance', description: 'Plans and prices, and suspending businesses that have not paid.', permissions: ['businesses.view', 'businesses.setup', 'businesses.suspend', 'plans.view', 'plans.manage', 'packs.view'] },
  { name: 'Support', description: 'Answers businesses, helps people sign in and looks inside without changing anything.', permissions: ['businesses.view', 'businesses.people', 'businesses.enter', 'support.view', 'support.reply'] },
  { name: 'Onboarding', description: 'Brings businesses in and sets them up.', permissions: ['businesses.view', 'businesses.create', 'businesses.setup', 'businesses.people', 'businesses.enter', 'businesses.work', 'packs.view', 'plans.view', 'support.view'] },
  { name: 'Viewer', description: 'Sees the platform screens and changes nothing.', permissions: PLATFORM_KEYS.filter((k) => k.endsWith('.view')) },
];
