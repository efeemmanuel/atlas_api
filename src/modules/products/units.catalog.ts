/** Units every business has. A business can add its own (stored in the `units` table). */
export interface UnitDef {
  code: string;
  name: string;
  allowsDecimals: boolean;
}

/** Added for a new business as units of its own, so it can change or remove them. */
export const STARTER_UNITS: UnitDef[] = [
  { code: 'BAG', name: 'Bag', allowsDecimals: false },
  { code: 'CRT', name: 'Crate', allowsDecimals: false },
  { code: 'PACK', name: 'Pack', allowsDecimals: false },
  { code: 'DRUM', name: 'Drum', allowsDecimals: false },
  { code: 'ROLL', name: 'Roll', allowsDecimals: false },
];

export const STANDARD_UNITS: UnitDef[] = [
  { code: 'CTN', name: 'Carton', allowsDecimals: false },
  { code: 'PCS', name: 'Piece', allowsDecimals: false },
  { code: 'KG', name: 'Kilogram', allowsDecimals: true },
  { code: 'L', name: 'Litre', allowsDecimals: true },
];
