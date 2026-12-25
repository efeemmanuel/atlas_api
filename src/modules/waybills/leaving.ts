/**
 * What the papers of a load ask when it leaves and when it is delivered. Plain functions: shipments calls them inside its own transaction.
 * Two people count: each person's newest count is theirs, and two that are the same settle it.
 */
import { EntityManager } from 'typeorm';
import { SequencesService } from '../../common/sequences/sequences';
import type { Shipment } from '../shipments/shipment.entity';
import { CountAt, CountedLine, Waybill } from './waybill.entity';
import { WaybillErrors } from './waybills.errors';

type Load = Pick<Shipment, 'id' | 'tenantId'>;
type Q = Pick<EntityManager, 'query'>;
const same = (a: CountedLine[], b: CountedLine[]) => a.length === b.length && a.every((x) => b.some((y) => y.lineId === x.lineId && Math.abs(y.quantity - x.quantity) < 0.0005));

export interface Counted { byUser: string | null; name: string | null; at: Date; note: string | null; lines: CountedLine[] }
/** The newest count of each person, oldest first. A count of a load whose items changed since says nothing any more. */
export async function countsOf(m: Q, s: Load, at: CountAt): Promise<{ people: Counted[]; agreed: CountedLine[] | null }> {
  const rows: Counted[] = await m.query(
    `SELECT DISTINCT ON (coalesce(c.by_user::text, 'driver')) c.by_user AS "byUser", u.full_name AS name, c.created_at AS at, c.note, c.lines
       FROM load_counts c LEFT JOIN users u ON u.id = c.by_user AND u.tenant_id = c.tenant_id
      WHERE c.tenant_id = $1 AND c.shipment_id = $2 AND c.at = $3 ORDER BY coalesce(c.by_user::text, 'driver'), c.created_at DESC`, [s.tenantId, s.id, at]);
  const ids: string[] = (await m.query(`SELECT id FROM shipment_lines WHERE tenant_id = $1 AND shipment_id = $2`, [s.tenantId, s.id])).map((l: { id: string }) => l.id);
  const people = rows.filter((r) => r.lines.length === ids.length && r.lines.every((l) => ids.includes(l.lineId))).sort((a, b) => +new Date(a.at) - +new Date(b.at));
  const pair = people.find((p, i) => people.some((o, n) => n > i && same(p.lines, o.lines)));
  return { people, agreed: pair?.lines ?? null };
}

/** Whether the driver still counts, so their page doesn't say how many there should be. */
export async function countsBlind(m: Q, s: Pick<Shipment, 'id' | 'tenantId' | 'status'>): Promise<boolean> {
  if (['assigned', 'ready'].includes(s.status)) return !(await countsOf(m, s, 'loading')).agreed;
  return ['dispatched', 'in_transit'].includes(s.status) && !(await countsOf(m, s, 'unloading')).people.length;
}

/** The papers are on board and, where two people count, what they agreed on: that is what was loaded. Whatever leaves has a waybill. */
export async function readyToLeave(m: EntityManager, s: Load, countTwice: boolean, sequences: SequencesService): Promise<CountedLine[] | null> {
  const w = await waybillOf(m, s) ?? (await makeWaybill(m, s, sequences, null));
  const missing = w.papers.filter((p) => !p.onBoard).map((p) => p.name);
  if (missing.length) throw WaybillErrors.papersMissing(missing.join(', '));
  if (!countTwice) return null;
  const { people, agreed } = await countsOf(m, s, 'loading');
  if (!agreed) throw people.length > 1 ? WaybillErrors.countAgain() : WaybillErrors.countFirst();
  return agreed;
}

/** Whoever receives is the second one to count. What they say stands, and a difference is said: nobody is kept waiting at the gate for it. */
export async function unloaded(m: EntityManager, s: Load, by: string | null, got: Map<string, number>, atCustomer: boolean): Promise<string | null> {
  const { people } = await countsOf(m, s, 'unloading');
  const others = atCustomer ? people : people.filter((p) => p.byUser !== by);
  if (!others.length) throw people.length ? WaybillErrors.otherReceiver() : WaybillErrors.unloadFirst();
  const last = others[others.length - 1];
  const off = last.lines.filter((l) => Math.abs(l.quantity - got.get(l.lineId)!) >= 0.0005);
  if (!off.length) return null;
  const names: { id: string; name: string }[] = await m.query(
    `SELECT l.id, coalesce(p.name, l.description, 'Item ' || l.line_number) AS name FROM shipment_lines l LEFT JOIN products p ON p.id = l.product_id AND p.tenant_id = l.tenant_id WHERE l.tenant_id = $1 AND l.id = ANY($2)`, [s.tenantId, off.map((l) => l.lineId)]);
  return off.map((l) => `${names.find((n) => n.id === l.lineId)?.name}: ${l.quantity} came off the vehicle, ${got.get(l.lineId)} received`).join('; ') + '.';
}

export const waybillOf = (m: EntityManager, s: Load) => m.findOneBy(Waybill, { tenantId: s.tenantId, shipmentId: s.id });
export const makeWaybill = async (m: EntityManager, s: Load, sequences: SequencesService, madeBy: string | null) =>
  m.save(m.create(Waybill, { tenantId: s.tenantId, shipmentId: s.id, number: await sequences.next(s.tenantId, 'WAY', m), papers: [], crossesBorder: false, madeBy }));
