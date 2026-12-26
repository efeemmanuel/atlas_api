/**
 * "Opposite the yellow church" is on no map, but after the first delivery Atlas knows where it is. No AI and no other service: only this business's own
 * deliveries. A place is learned when the office puts a pin, or when a receiver gives the code at the door and the rider's phone says where that was.
 * It is offered, with where it comes from; a person saves the delivery.
 */
import { DataSource, EntityManager } from 'typeorm';
import { AddressCopy, kmBetween } from '../../common/numbers';
import type { BranchScope } from '../access/access.service';
import { KnownPlace } from './known-place.entity';

export interface PlaceAsked { line1?: string; city?: string; phone?: string }
export interface PlaceFound {
  line1: string; city: string | null; state: string | null; latitude: number; longitude: number; source: 'office' | 'rider'; times: number; lastAt: Date;
  /** same: the same words. alike: nearly the same. receiver: where this receiver got the last one. */
  by: 'same' | 'alike' | 'receiver';
  /** Good enough to fill in by itself: the same words, and a pin from the office or two deliveries that ended in one spot. */
  sure: boolean;
}

const SHORT: Record<string, string> = { opp: 'opposite', st: 'street', str: 'street', rd: 'road', ave: 'avenue', av: 'avenue', cl: 'close', cres: 'crescent', est: 'estate', bstop: 'busstop', blk: 'block', hse: 'house', nr: 'near', exp: 'expressway', express: 'expressway', jn: 'junction' };
const EMPTY = new Set(['the', 'a', 'of', 'at', 'in', 'on', 'no', 'number', 'by', 'state', 'nigeria', 'lagos']);
/** Phones are off by this much between houses, and more; two riders further apart were at two places. */
const SAME_SPOT_KM = 0.3, FAR_KM = 1, ALIKE = 0.7;

/** The words of an address that say where it is. */
export function placeWords(line1: string, city?: string | null): string[] {
  const all = `${line1} ${city ?? ''}`.toLowerCase().replace(/bus\s+stop/g, 'busstop').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  return [...new Set(all.map((w) => SHORT[w] ?? w).filter((w) => w && !EMPTY.has(w)))].sort();
}
const keyOf = (words: string[]) => words.join(' ').slice(0, 400);
/** "Ikeja" or "Lekki" is a whole town, not a door. */
const tooVague = (words: string[]) => words.length < 3;
const numbered = (words: string[]) => words.filter((w) => /\d/.test(w)).join(' ');
/** 1 = the same words. House 14 and house 41 are never alike. */
export function likeness(a: string[], b: string[]) {
  if (numbered(a) !== numbered(b)) return 0;
  const both = a.filter((w) => b.includes(w)).length;
  return both / (a.length + b.length - both);
}

/** Called where a delivery is saved or ends, inside that transaction. */
export async function rememberPlace(m: EntityManager, tenantId: string, a: Pick<AddressCopy, 'line1' | 'city' | 'state'>, at: { latitude: number; longitude: number }, source: 'office' | 'rider') {
  const words = placeWords(a.line1, a.city);
  if (tooVague(words)) return;
  const repo = m.getRepository(KnownPlace), key = keyOf(words), now = new Date();
  const fresh = { tenantId, key, words, line1: a.line1.slice(0, 200), city: a.city, state: a.state, ...at, source, times: source === 'rider' ? 1 : 0, lastAt: now };
  const { raw } = await repo.createQueryBuilder().insert().values(fresh).orIgnore().returning('id').execute();
  if (raw.length) return;
  const old = await repo.findOne({ where: { tenantId, key }, lock: { mode: 'pessimistic_write' } });
  if (!old) return;
  const km = kmBetween(old.latitude, old.longitude, at.latitude, at.longitude), near = km <= SAME_SPOT_KM;
  const seen = { line1: fresh.line1, city: a.city ?? old.city, state: a.state ?? old.state, lastAt: now };
  if (source === 'office') await repo.update(old.id, { ...seen, ...(km > 0.001 && { ...at, source, times: near ? old.times : 0 }) });
  // A pin somebody put there stays; deliveries only confirm it.
  else if (old.source === 'office') await repo.update(old.id, near ? { ...seen, times: old.times + 1 } : { lastAt: now });
  else if (!near) await repo.update(old.id, { ...seen, ...at, times: 1 });
  else {
    const n = Math.min(old.times, 9), middle = (was: number, is: number) => Number(((was * n + is) / (n + 1)).toFixed(6));
    await repo.update(old.id, { ...seen, latitude: middle(old.latitude, at.latitude), longitude: middle(old.longitude, at.longitude), times: old.times + 1 });
  }
}

/** Where a delivery ended, when the code proved it. A phone far from the pin of the office says something is wrong, so nothing is learned from it. */
export async function learnFromDoor(m: EntityManager, tenantId: string, to: AddressCopy | null, latitude?: number, longitude?: number) {
  if (!to || latitude == null || longitude == null) return;
  if (to.latitude != null && to.longitude != null && kmBetween(Number(to.latitude), Number(to.longitude), latitude, longitude) > FAR_KM) return;
  await rememberPlace(m, tenantId, to, { latitude, longitude }, 'rider');
}

/** For each address (or receiver's phone) the place this business knows, or null. The answers stand in the order of the questions. */
export async function findPlaces(db: DataSource, tenantId: string, asked: PlaceAsked[], scope: BranchScope): Promise<(PlaceFound | null)[]> {
  const wanted = asked.map((q) => placeWords(q.line1 ?? '', q.city)), all = [...new Set(wanted.filter((w) => !tooVague(w)).flat())];
  const known = all.length ? await db.getRepository(KnownPlace).createQueryBuilder('p').where('p.tenant_id = :tenantId AND p.words && :all', { tenantId, all }).getMany() : [];
  const byKey = new Map(known.map((k) => [k.key, k]));
  const say = (k: KnownPlace, by: PlaceFound['by']): PlaceFound => ({
    line1: k.line1, city: k.city, state: k.state, latitude: k.latitude, longitude: k.longitude, source: k.source, times: k.times, lastAt: k.lastAt, by, sure: by === 'same' && (k.source === 'office' || k.times >= 2),
  });
  const phones = [...new Set(asked.filter((q, i) => q.phone && !wanted[i].length).map((q) => q.phone!))];
  const last: { phone: string; to: AddressCopy }[] = phones.length ? await db.query(
    `SELECT DISTINCT ON (receiver_phone) receiver_phone AS phone, destination_address AS "to" FROM shipments
      WHERE tenant_id = $1 AND receiver_phone = ANY($2) AND status = 'delivered' AND destination_address IS NOT NULL AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) ORDER BY receiver_phone, delivered_at DESC`, [tenantId, phones, scope === 'all' ? null : scope]) : [];
  const theirs = last.length ? await db.getRepository(KnownPlace).createQueryBuilder('p').where('p.tenant_id = :tenantId AND p.key IN (:...keys)', { tenantId, keys: last.map((l) => keyOf(placeWords(l.to.line1, l.to.city))) }).getMany() : [];

  return asked.map((q, i) => {
    const words = wanted[i];
    if (!words.length) {
      const l = last.find((x) => x.phone === q.phone), k = l && theirs.find((x) => x.key === keyOf(placeWords(l.to.line1, l.to.city)));
      return k ? say(k, 'receiver') : null;
    }
    if (tooVague(words)) return null;
    const same = byKey.get(keyOf(words));
    if (same) return say(same, 'same');
    const [best] = known.map((k) => ({ k, like: likeness(words, k.words) })).filter((x) => x.like >= ALIKE).sort((x, y) => y.like - x.like || y.k.times - x.k.times);
    return best ? say(best.k, 'alike') : null;
  });
}
