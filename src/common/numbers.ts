/** Small helpers many modules share. */
import { ValueTransformer } from 'typeorm';

/** numeric columns come back from Postgres as strings: turn them into numbers. */
export const quantity: ValueTransformer = {
  to: (v: number | null | undefined) => v,
  from: (v: string | null) => (v === null ? null : Number(v)),
};

export const round3 = (n: number) => Math.round(n * 1000) / 1000;
export const today = () => new Date().toISOString().slice(0, 10);
export const qty = (n: number) => n.toLocaleString('en', { maximumFractionDigits: 3 });

/** An address as a record keeps it: a copy, so a later change elsewhere never touches it. */
export interface AddressCopy {
  label: string | null;
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  country: string;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
}
