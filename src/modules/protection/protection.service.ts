/** ProtectionService: what the owners hear about the rules themselves, and whether there are enough people for them. */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Holder, holdersOf, outsidersOf, ownersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';
import { SurpriseService } from './surprise.service';

const WORDS: Record<string, string> = {
  lossReports: 'Damage and losses are reported first', lossPhoto: 'Photo of damaged goods', lossWitness: 'A second person confirms', lossOutside: 'Approved outside the branch',
  surpriseCounts: 'Surprise counts', surpriseProducts: 'Products in a surprise count', fixedPrices: 'Fixed prices', codeToCustomer: 'Delivery codes go to the customer',
};

@Injectable()
export class ProtectionService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
    private readonly surprises: SurpriseService,
  ) {}

  /** The owners hear it when a rule is switched off or made smaller, except from whoever did it. */
  async rulesChanged(tenantId: string, by: string, rules: Record<string, { from: unknown; to: unknown }>) {
    if (rules.surpriseCounts) await this.surprises.redraw(tenantId);
    const off = Object.keys(rules).filter((k) => WORDS[k] && Number(rules[k].to ?? 0) < Number(rules[k].from ?? 0));
    if (!off.length) return;
    const said = off.map((k) => (rules[k].to ? `${WORDS[k]} (${rules[k].from} to ${rules[k].to})` : WORDS[k]));
    await this.tellOwners(tenantId, by, 'Theft protection was made less strict', (who) => `${who} switched off or lowered: ${said.join(', ')}.`, '/settings?tab=protection');
  }

  async pricesChanged(tenantId: string, by: string, changed: { id: string; name: string; from: number | null; to: number | null }[]) {
    const { fixedPrices } = await this.settings.getOperational(tenantId);
    // Only what makes selling cheaper possible is worth a message; a first price is not a change.
    const lower = changed.filter((c) => c.from !== null && (c.to === null || c.to < c.from));
    if (!fixedPrices || !lower.length) return;
    // No amounts: not everybody who hears this may see prices.
    await this.tellOwners(tenantId, by, 'Prices were lowered', (who) => `${who} lowered the price of ${lower[0].name}${lower.length > 1 ? ` and ${lower.length - 1} more` : ''}.`, lower.length === 1 ? `/products?open=${lower[0].id}` : '/products/prices');
  }

  async voided(p: { tenantId: string; by: string; number: string; reason: string; href: string }) {
    if (!(await this.settings.getOperational(p.tenantId)).lossReports) return;
    await this.tellOwners(p.tenantId, p.by, `${p.number} was voided`, (who) => `${who} took these goods out of stock again${p.reason ? `: ${p.reason}` : '.'}`, p.href);
  }

  private async tellOwners(tenantId: string, by: string, title: string, detail: (who: string) => string, href: string) {
    const [u] = await this.db.query('SELECT full_name AS name FROM users WHERE id = $1', [by]);
    await this.notices.tell(tenantId, (await ownersOf(this.db, tenantId)).filter((x) => x !== by), { title, detail: detail(u?.name ?? 'Somebody from Atlas'), href, email: true });
  }

  /** Per branch: who can report, confirm, decide and count, and what is missing. The screen shows only what belongs to the rules that are on. */
  async readiness(tenantId: string) {
    const rules = await this.settings.getOperational(tenantId);
    const branches: { id: string; name: string }[] = await this.db.query(
      `SELECT b.id, b.name FROM branches b WHERE b.tenant_id = $1 AND b.status = 'active' AND EXISTS (SELECT 1 FROM locations l WHERE l.tenant_id = b.tenant_id AND l.branch_id = b.id AND l.status = 'active') ORDER BY b.name`, [tenantId]);
    const names = (x: Holder[]) => x.map((p) => p.name);
    const [{ unpriced, phoneless }] = await this.db.query(
      `SELECT (SELECT count(*)::int FROM products WHERE tenant_id = $1 AND status = 'active' AND price IS NULL AND kind = 'goods') AS unpriced,
              (SELECT count(*)::int FROM partners p WHERE p.tenant_id = $1 AND p.is_customer AND p.status = 'active' AND p.phone IS NULL AND NOT EXISTS (SELECT 1 FROM partner_addresses a WHERE a.partner_id = p.id AND a.contact_phone IS NOT NULL)) AS phoneless`, [tenantId]);
    return {
      unpriced, phoneless, countsOn: await this.settings.isModuleEnabled(tenantId, 'counts'),
      branches: await Promise.all(branches.map(async (b) => {
        const at = (permission: string) => holdersOf(this.db, tenantId, permission, b.id);
        const [reporters, witnesses, deciders, counters, discounts] = await Promise.all([at('inventory.adjust'), at('losses.confirm'), rules.lossOutside ? outsidersOf(this.db, tenantId, 'losses.approve', b.id) : at('losses.approve'), at('counts.fill'), at('orders.discount')]);
        const problems: string[] = [];
        if (rules.lossReports) {
          if (rules.lossWitness && new Set([...reporters, ...witnesses].map((p) => p.id)).size < 2) problems.push('Only one person here can report or confirm damage, so nobody confirms it.');
          if (!deciders.length) problems.push(rules.lossOutside ? 'Nobody outside this branch may approve damage and losses.' : 'Nobody may approve damage and losses here.');
          else if (deciders.length === 1 && reporters.some((p) => p.id === deciders[0].id)) problems.push(`${deciders[0].name} is the only one who can approve, and may report too.`);
        }
        if (rules.surpriseCounts > 0 && !counters.length) problems.push('Nobody here may count stock.');
        if (rules.fixedPrices && !discounts.length) problems.push('Nobody may approve discounts here.');
        return { ...b, reporters: names(reporters), witnesses: names(witnesses), deciders: names(deciders), counters: names(counters), discounts: names(discounts), problems };
      })),
    };
  }
}
