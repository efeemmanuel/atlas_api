import { MigrationInterface, QueryRunner } from 'typeorm';
import { lockLink, newLinkKey, openLink } from '../../../common/link-key';

/** Written by hand: every link that is already out goes on working. Table, the readable column, the hash, the locked key, and the names of the two indexes. */
const LINKS = [
  { table: 'rider_pages', plain: 'token', hash: 'token_hash', locked: 'token_locked', was: 'IDX_c487752b9f860f8cf34f61731b', now: 'IDX_3f01f59053d4d0b5069a0fbe8e' },
  { table: 'client_links', plain: 'token', hash: 'token_hash', locked: 'token_locked', was: 'IDX_77cc30a32a7a495275b1e5e82c', now: 'IDX_e65db79bfe18db39d3f0d2bf75' },
  { table: 'client_days', plain: 'token', hash: 'token_hash', locked: 'token_locked', was: 'IDX_c7bd6ba42cd7ae712a9d0e9ed5', now: 'IDX_e7eeb62e785a267c792f3e4f8e' },
  { table: 'tracking_links', plain: 'token', hash: 'token_hash', locked: 'token_locked', was: 'IDX_6291b7cf2f334e42714898ec71', now: 'IDX_3d39124eaf77ea6719906187ff' },
  { table: 'tracking_links', plain: 'share_token', hash: 'share_hash', locked: 'share_locked', was: 'IDX_c4bd5a547ab1bfdb44aba19c5f', now: 'IDX_c1345d0a8bdd4b542e3b92d000' },
  { table: 'sales_invoices', plain: 'share_token', hash: 'share_hash', locked: 'share_locked', was: 'IDX_c233a0744a844f75b7deef7f21', now: 'IDX_d40803db8b905ba57906c8c576' },
];
const PHONES = { phone_hash: 'character varying(64)', phone_name: 'character varying(60)', phone_since: 'TIMESTAMP WITH TIME ZONE', ask_hash: 'character varying(64)', ask_name: 'character varying(60)', asked_at: 'TIMESTAMP WITH TIME ZONE' };

/** One column into another, some rows at a time. */
async function turn(q: QueryRunner, table: string, from: string, to: string, how: (v: string) => string) {
  for (;;) {
    const rows: { id: string; v: string }[] = await q.query(`SELECT id, ${from} AS v FROM ${table} WHERE ${from} IS NOT NULL AND ${to} IS NULL LIMIT 1000`);
    if (!rows.length) return;
    await q.query(`UPDATE ${table} t SET ${to} = x.v FROM unnest($1::uuid[], $2::text[]) AS x(id, v) WHERE t.id = x.id`, [rows.map((r) => r.id), rows.map((r) => how(r.v))]);
  }
}

export class LockedLinks1798360046260 implements MigrationInterface {
  name = 'LockedLinks1798360046260';

  public async up(q: QueryRunner): Promise<void> {
    for (const { table, plain, hash, locked, was, now } of LINKS) {
      await q.query(`ALTER TABLE ${table} ADD ${hash} character varying(64), ADD ${locked} character varying(160)`);
      await turn(q, table, plain, locked, lockLink);
      await q.query(`UPDATE ${table} SET ${hash} = encode(sha256(${plain}::bytea), 'hex') WHERE ${plain} IS NOT NULL`);
      if (plain === 'token') await q.query(`ALTER TABLE ${table} ALTER ${hash} SET NOT NULL, ALTER ${locked} SET NOT NULL`);
      await q.query(`DROP INDEX "${was}"`);
      await q.query(`ALTER TABLE ${table} DROP COLUMN ${plain}`);
      await q.query(`CREATE UNIQUE INDEX "${now}" ON ${table} (${hash})`);
    }
    for (const [name, type] of Object.entries(PHONES)) await q.query(`ALTER TABLE rider_pages ADD ${name} ${type}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const name of Object.keys(PHONES)) await q.query(`ALTER TABLE rider_pages DROP COLUMN ${name}`);
    for (const { table, plain, hash, locked, was, now } of LINKS) {
      await q.query(`ALTER TABLE ${table} ADD ${plain} character varying(43)`);
      await turn(q, table, locked, plain, (v) => openLink(v) ?? newLinkKey());
      if (plain === 'token') await q.query(`ALTER TABLE ${table} ALTER ${plain} SET NOT NULL`);
      await q.query(`DROP INDEX "${now}"`);
      await q.query(`ALTER TABLE ${table} DROP COLUMN ${hash}, DROP COLUMN ${locked}`);
      await q.query(`CREATE UNIQUE INDEX "${was}" ON ${table} (${plain})`);
    }
  }
}
