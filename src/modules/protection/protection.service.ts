/** ProtectionService: what the owners hear about the rules themselves, and what they still need. */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ApprovalChoice, approvalsOf, levelFor, TeamSize } from '../access/approvals';
import { holdersOf, ownersOf } from '../access/holders';
import { NoticesService } from '../notices/notices.service';
import { SettingsService } from '../settings/settings.service';

const WORDS: Record<string, string> = {
  fixedPrices: 'Fixed prices', codeToCustomer: 'Delivery codes go to the customer',
};

@Injectable()
export class ProtectionService {
  constructor(
    private readonly db: DataSource,
    private readonly settings: SettingsService,
    private readonly notices: NoticesService,
  ) {}

  /** The owners hear it when a rule is switched off or made smaller, except from whoever did it. */
  async rulesChanged(tenantId: string, by: string, rules: Record<string, { from: unknown; to: unknown }>) {
    const off = Object.keys(rules).filter((k) => WORDS[k] && Number(rules[k].to ?? 0) < Number(rules[k].from ?? 0));
    await this.approvalsChanged(tenantId, by, rules);
    if (!off.length) return;
    await this.tellOwners(tenantId, by, 'Theft protection was made less strict', (who) => `${who} switched off: ${off.map((k) => WORDS[k]).join(', ')}.`, '/settings?tab=protection');
  }

  private async approvalsChanged(tenantId: string, by: string, rules: Record<string, { from: unknown; to: unknown }>) {
    const said: string[] = [];
    if (rules.approvals || rules.teamSize) {
      const now = await this.settings.getOperational(tenantId), { people } = await approvalsOf(this.db, tenantId);
      const before = levelFor((rules.approvals ? rules.approvals.from : now.approvals) as ApprovalChoice, (rules.teamSize ? rules.teamSize.from : now.teamSize) as TeamSize, people);
      const after = levelFor(now.approvals, now.teamSize, people), order = ['none', 'important', 'all'];
      if (order.indexOf(after) < order.indexOf(before)) said.push(after === 'none' ? 'Nobody has to approve anything any more.' : 'A second person now approves only counts that differ, cash and prices below the usual.');
    }
    const cash = rules.cashSecondCountFrom;
    if (cash && Number(cash.to) > Number(cash.from ?? 0)) said.push('Smaller amounts of cash are counted by one person only.');
    if (said.length) await this.tellOwners(tenantId, by, 'Fewer things need a second person', (who) => `${said.join(' ')} Changed by ${who}.`, '/settings?tab=protection');
  }

  async pricesChanged(tenantId: string, by: string, changed: { id: string; name: string; from: number | null; to: number | null }[]) {
    const { fixedPrices } = await this.settings.getOperational(tenantId);
    // Only what makes selling cheaper possible is worth a message; a first price is not a change.
    const lower = changed.filter((c) => c.from !== null && (c.to === null || c.to < c.from));
    if (!fixedPrices || !lower.length) return;
    // No amounts: not everybody who hears this may see prices.
    await this.tellOwners(tenantId, by, 'Prices were lowered', (who) => `${who} lowered the price of ${lower[0].name}${lower.length > 1 ? ` and ${lower.length - 1} more` : ''}.`, lower.length === 1 ? `/products?open=${lower[0].id}` : '/products/prices');
  }

  private async tellOwners(tenantId: string, by: string, title: string, detail: (who: string) => string, href: string) {
    const [u] = await this.db.query('SELECT full_name AS name FROM users WHERE id = $1', [by]);
    await this.notices.tell(tenantId, (await ownersOf(this.db, tenantId)).filter((x) => x !== by), { title, detail: detail(u?.name ?? 'Somebody from Atlas'), href, email: true });
  }

  /** What the rules still need. The screen shows only what belongs to the rules that are on. */
  async readiness(tenantId: string) {
    const branches: { id: string; name: string }[] = await this.db.query(`SELECT id, name FROM branches WHERE tenant_id = $1 AND status = 'active' ORDER BY name`, [tenantId]);
    const [{ unpriced, phoneless }] = await this.db.query(
      `SELECT (SELECT count(*)::int FROM products WHERE tenant_id = $1 AND status = 'active' AND price IS NULL AND kind = 'goods') AS unpriced,
              (SELECT count(*)::int FROM partners p WHERE p.tenant_id = $1 AND p.is_customer AND p.status = 'active' AND p.phone IS NULL AND NOT EXISTS (SELECT 1 FROM partner_addresses a WHERE a.partner_id = p.id AND a.contact_phone IS NOT NULL)) AS phoneless`, [tenantId]);
    const { level, people } = await approvalsOf(this.db, tenantId);
    return { approvals: { level, people, auto: levelFor('auto', (await this.settings.getOperational(tenantId)).teamSize, people) }, unpriced, phoneless, branches: await Promise.all(branches.map(async (b) => ({ ...b, discounts: (await holdersOf(this.db, tenantId, 'orders.discount', b.id)).map((p) => p.name) }))) };
  }
}
