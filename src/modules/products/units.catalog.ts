/** Units every business has. A business can add its own (stored in the `units` table). */
export interface UnitDef {
  code: string;
  name: string;
  allowsDecimals: boolean;
}

export const STANDARD_UNITS: UnitDef[] = [
  { code: 'CTN', name: 'Carton', allowsDecimals: false },
  { code: 'PCS', name: 'Piece', allowsDecimals: false },
  { code: 'KG', name: 'Kilogram', allowsDecimals: true },
  { code: 'L', name: 'Litre', allowsDecimals: true },
];
