/** The kinds of business as they are now: what the code gives each (catalog.ts), with the name, the words and the ticks the Atlas team chose. */
import { DataSource, EntityManager } from 'typeorm';
import { BusinessModel, MODELS } from './catalog';

/** Kept on the pack, by kind. Only what differs from the catalog, so a feature that comes later still starts the usual way. */
export type KindChanges = Record<string, { name?: string; description?: string; /** Ticked or unticked to begin with. */ features?: Record<string, boolean> }>;

export const withChanges = (changes: KindChanges): BusinessModel[] =>
  MODELS.map((m) => {
    const c = changes[m.key];
    return c ? { ...m, name: c.name ?? m.name, description: c.description ?? m.description, features: m.features.map((f) => ({ ...f, on: c.features?.[f.key] ?? f.on })) } : m;
  });

export async function kindsNow(db: DataSource | EntityManager): Promise<BusinessModel[]> {
  const rows: { kinds: KindChanges }[] = await db.query('SELECT kinds FROM sector_packs WHERE key IS NOT NULL');
  return withChanges(Object.assign({}, ...rows.map((r) => r.kinds)));
}
