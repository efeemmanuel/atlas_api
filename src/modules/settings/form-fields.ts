/**
 * What a form asks for besides the few things it always needs, per kind of business (`delivers`).
 * The Atlas team decides: off (left out), optional or required. Name, phone, address and money are never in here.
 */
import type { Delivers } from './entities/organisation-settings.entity';

export const FIELD_STATES = ['off', 'optional', 'required'] as const;
export type FieldState = (typeof FIELD_STATES)[number];
type Form = 'rider' | 'vehicle' | 'delivery';

/** `has`: the names in the record. `filled`: Atlas fills in something by itself, so it can't be required. */
export const FORM_FIELDS = {
  'rider.licence': { label: 'Licence number and expiry date', has: ['licenceNumber', 'licenceExpiresAt'], others: 'required', own: 'optional' },
  'rider.licenceMore': { label: 'Licence class and issue date', has: ['licenceClass', 'licenceIssuedAt'], others: 'optional', own: 'off' },
  'rider.email': { label: 'Email', has: ['email'], others: 'optional', own: 'off' },
  'rider.employment': { label: 'Works with you as', has: ['employmentType'], filled: true, others: 'optional', own: 'off' },
  'rider.emergency': { label: 'Emergency contact', has: ['emergencyContactName', 'emergencyContactPhone'], others: 'optional', own: 'off' },
  'vehicle.make': { label: 'Make and model', has: ['make', 'model'], others: 'optional', own: 'optional' },
  'vehicle.colour': { label: 'Colour', has: ['colour'], others: 'optional', own: 'optional' },
  'vehicle.year': { label: 'Year', has: ['year'], others: 'optional', own: 'off' },
  'vehicle.capacity': { label: 'Capacity', has: ['capacity', 'capacityUnit'], others: 'optional', own: 'off' },
  'vehicle.ownership': { label: 'Ownership', has: ['ownership'], filled: true, others: 'optional', own: 'off' },
  'vehicle.odometer': { label: 'Odometer', has: ['odometerKm'], filled: true, others: 'optional', own: 'off' },
  'delivery.receiverEmail': { label: 'Email of the receiver', has: ['receiverEmail'], others: 'optional', own: 'optional' },
  'delivery.note': { label: 'Note', has: ['note'], others: 'optional', own: 'optional' },
} as const satisfies Record<`${Form}.${string}`, { label: string; has: readonly string[]; filled?: true } & Record<Delivers, FieldState>>;

export type FieldKey = keyof typeof FORM_FIELDS;
export type FieldRules = Record<FieldKey, FieldState>;
export const FIELD_KEYS = Object.keys(FORM_FIELDS) as FieldKey[];

/** What counts: what the team chose, else what Atlas starts with. */
export const rulesOf = (kind: Delivers, saved: Partial<FieldRules> = {}) => Object.fromEntries(FIELD_KEYS.map((k) => [k, saved[k] ?? FORM_FIELDS[k][kind]])) as FieldRules;

/** The first required field that is empty. `changed`: only look at fields somebody sent, for a change to one that exists. */
export function missingField(rules: FieldRules, form: Form, record: object, changed?: object): string | null {
  const r = record as Record<string, unknown>;
  const key = FIELD_KEYS.find((k) => {
    const has: readonly string[] = FORM_FIELDS[k].has;
    return k.startsWith(`${form}.`) && rules[k] === 'required' && (!changed || has.some((h) => h in changed)) && has.some((h) => r[h] === undefined || r[h] === null || r[h] === '');
  });
  return key ? FORM_FIELDS[key].label : null;
}
