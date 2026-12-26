/**
 * Private details: phones, emails, licence and tax numbers, prices, servicing costs.
 *
 * Whoever lacks the permission gets dots (or nothing, for money) in every answer of the API, whatever screen asks.
 * It works on field names, so a new route is covered without anything to remember: a new private field gets a line in FIELDS.
 * What people type into notes and messages is not looked at.
 */
import { StreamableFile } from '@nestjs/common';
import type { BranchScope } from './access.service';

export type Secret = 'customers' | 'staff' | 'numbers' | 'prices' | 'costs' | 'servicing';
export const SECRETS: Secret[] = ['customers', 'staff', 'numbers', 'prices', 'costs', 'servicing'];
export const secretPermission = (s: Secret) => `private.${s}`;
/** Where the person may see each kind; a kind that is missing is hidden everywhere. */
export type Sees = Map<Secret, BranchScope>;

const DOT = '•';
export const isMasked = (v: unknown) => typeof v === 'string' && v.includes(DOT);

/** The last two digits stay, so two people on a list can be told apart. */
export function maskText(v: string) {
  if (v.includes('@')) return `${v[0]}${DOT.repeat(3)}@${DOT.repeat(3)}`;
  return DOT.repeat(4) + (v.length >= 6 ? v.slice(-2) : '');
}

/** "contact" is whoever the record is about: a member of staff or a customer. Names as sent, without underscores, in small letters. */
const FIELDS: Record<string, Secret | 'contact'> = {
  phone: 'contact', email: 'contact',
  receiverphone: 'customers', receiveremail: 'customers', deliverycontactphone: 'customers', contactphone: 'contact', contactemail: 'contact', providercontact: 'customers',
  sentto: 'customers', emergencycontactphone: 'staff', driverphone: 'staff', truckdriverphone: 'staff', truckdriveremail: 'staff',
  licencenumber: 'numbers', taxid: 'numbers', documentnumber: 'numbers',
  kinphone: 'customers', fare: 'prices', takings: 'prices',
  oldphone: 'customers', newphone: 'customers',
  unitcost: 'costs', costprice: 'costs',
  unitprice: 'prices', listprice: 'prices', price: 'prices', discountamount: 'prices', linetotal: 'prices', subtotal: 'prices', openvalue: 'prices', ordervalue: 'prices', charge: 'prices', declaredvalue: 'prices', waitingcharge: 'prices', collectgoods: 'prices', collectatdoor: 'prices',
};
const plain = (k: string) => k.replace(/_/g, '').toLowerCase();

/** Routes that only ever show people their own business, or Atlas itself: nothing to hide. */
/** Following: the driver of a truck somebody was asked to go along with. */
const OPEN = ['following', 'auth', 'settings', 'branches', 'billing', 'support', 'notifications', 'platform', 'integrations'];
const STAFF_ROUTES = ['drivers', 'employees', 'invitations', 'locations', 'staff', 'tasks'];
const STAFF_PARENT = /driver|rider|employee|people|person|user|assignee/i;

const routeOf = (path: string) => path.replace(/^\/?(api\/v1\/)?/, '').split(/[/?]/)[0];

function secretOf(key: string, parent: Record<string, unknown>, staff: boolean): Secret | null {
  const f = FIELDS[plain(key)];
  if (f) return f === 'contact' ? (staff ? 'staff' : 'customers') : f;
  if (key === 'total' && 'subtotal' in parent) return 'prices';
  if (key === 'value' && 'orders' in parent && 'branchId' in parent) return 'prices';
  if (key === 'cost' && 'workDone' in parent) return 'servicing';
  return null;
}

/** A copy of an answer with what this person may not see hidden. Their own record stays whole. */
export function hidePrivate(data: unknown, path: string, sees: Sees, userId: string): unknown {
  const route = routeOf(path);
  if (OPEN.includes(route) || SECRETS.every((s) => sees.get(s) === 'all')) return data;

  const walk = (v: unknown, staff: boolean, branch: string | null): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, staff, branch));
    if (!v || typeof v !== 'object' || !isRecord(v)) return v;
    const o = v as Record<string, unknown>;
    const at = typeof o.branchId === 'string' ? o.branchId : branch;
    const own = staff && (o.id === userId || o.userId === userId);
    return Object.fromEntries(
      Object.entries(o).map(([k, x]) => {
        const s = x == null || x === '' || own ? null : secretOf(k, o, staff);
        const where = s && sees.get(s);
        if (s && !(where === 'all' || (where && (!at || where.includes(at))))) {
          // The list's own `total` is a count and never gets here; money goes away instead of showing as 0.
          return [k, s === 'prices' || s === 'costs' || s === 'servicing' ? null : maskText(String(x))];
        }
        return [k, typeof x === 'object' ? walk(x, staff || STAFF_PARENT.test(k), at) : x];
      }),
    );
  };
  return walk(data, STAFF_ROUTES.includes(route), null);
}

/** Dates and files pass through untouched. */
const isRecord = (v: object) => !(v instanceof Date || v instanceof StreamableFile || Buffer.isBuffer(v));

/** Forms send back what they were shown. Dots are not a phone number, so they are dropped: the saved one stays. */
export function dropMasked(body: unknown): void {
  if (Array.isArray(body)) return body.forEach(dropMasked);
  if (!body || typeof body !== 'object') return;
  const o = body as Record<string, unknown>;
  for (const [k, v] of Object.entries(o)) {
    if (FIELDS[plain(k)] && isMasked(v)) delete o[k];
    else dropMasked(v);
  }
}
