/**
 * On the server only (see GO-LIVE.md):
 *   npm run backup                          make a copy; run this every night
 *   npm run backup:test                     prove that the newest copy can be put back; run this every month
 *   npm run backup:restore -- <file> <new database>
 */
import { config } from 'dotenv';
import { Backup, Held } from './backup';

config({ quiet: true });

const size = (n: number) => (n < 1e6 ? `${Math.ceil(n / 1e3)} KB` : `${(n / 1e6).toFixed(1)} MB`);
const inside = (h: Held) => `${h.businesses} businesses, ${h.people} people, ${h.deliveries} deliveries, the last one of ${h.lastDelivery?.toISOString().slice(0, 16).replace('T', ' ') ?? 'never'} (UTC)`;

async function run() {
  const [what, file, database] = process.argv.slice(2);
  const backup = new Backup({ env: process.env, say: console.warn });
  if (what === 'make') {
    const x = await backup.make();
    console.log(`Backup made and read back: ${x.file} (${size(x.bytes)})`);
  } else if (what === 'test') {
    const x = await backup.test();
    console.log(`${x.file} can be put back. It holds ${inside(x)}.`);
  } else if (what === 'restore' && file && database) {
    console.log(`Put back into the new database ${database}: ${inside(await backup.restore(file, database))}.\nAtlas still uses the old one. To change over: stop Atlas, set DB_NAME=${database} in .env, start it.`);
  } else throw new Error('Say what to do: npm run backup, npm run backup:test, or npm run backup:restore -- <file> <new database>');
}
run().catch((e) => {
  console.error(`Failed: ${(e as Error).message}`);
  process.exit(1); // so whatever runs this every night knows
});
