/**
 * Asking and remembering, for any part of Atlas that needs somebody's yes:
 *   wordsNow     the version in use, or null when nobody is asked
 *   toAgree      the same, but null when this person (or link, or business) said yes to it already
 *   agree        writes the yes down, only to the words that are in use now
 *   assertAgreed refuses until then
 */
import { ConflictException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Consent, ConsentKind, ConsentText } from './consent.entity';
import { CONSENTS } from './consent.words';

type Db = DataSource | EntityManager;
export interface Words { kind: ConsentKind; version: number; title: string; body: string; note: string }
/** Who says yes: somebody who signs in, a delivery link, or a business as a whole (any of its people). */
export type Who = { tenantId: string } & ({ userId: string } | { linkId: string } | { business: true });

export const ConsentErrors = {
  needed: (title: string) => new ConflictException({ code: 'CONSENT_NEEDED', message: `Read "${title}" and tick the box first.` }),
  changed: () => new ConflictException({ code: 'CONSENT_CHANGED', message: 'These words have just changed. Read them again.' }),
};

export async function wordsNow(db: Db, kind: ConsentKind): Promise<Words | null> {
  const [t] = await db.getRepository(ConsentText).find({ where: { kind }, order: { version: 'DESC' }, take: 1 });
  if (t) return { kind, version: t.version, title: t.title, body: t.body, note: t.note };
  const { asked, title, body } = CONSENTS[kind];
  return asked ? { kind, version: 0, title, body, note: '' } : null;
}

export async function toAgree(db: Db, who: Who, kind: ConsentKind): Promise<Words | null> {
  const words = await wordsNow(db, kind);
  if (!words) return null;
  const { business, ...where } = who as Who & { business?: true };
  return (await db.getRepository(Consent).existsBy({ ...where, kind, version: words.version })) ? null : words;
}

export async function assertAgreed(db: Db, who: Who, kind: ConsentKind) {
  const words = await toAgree(db, who, kind);
  if (words) throw ConsentErrors.needed(words.title);
}

/** The full name of somebody who signs in, here or as one of the Atlas team. */
export const nameOf = async (db: Db, user: { userId: string; email: string }): Promise<string> =>
  (await db.query(`SELECT full_name AS name FROM users WHERE id = $1 UNION ALL SELECT full_name FROM platform_admins WHERE id = $1`, [user.userId]))[0]?.name ?? user.email;

/** `userId` or `linkId` of whoever ticked the box. Ticking twice counts once. */
export async function agree(db: Db, by: { tenantId: string; userId?: string; linkId?: string; name: string }, kind: ConsentKind, version: number) {
  const words = await wordsNow(db, kind);
  if (!words) return;
  if (words.version !== version) throw ConsentErrors.changed();
  await db.getRepository(Consent).createQueryBuilder().insert().values({ ...by, name: by.name.slice(0, 200), kind, version }).orIgnore().execute();
}
