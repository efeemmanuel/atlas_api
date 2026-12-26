/**
 * May the AI (or the speech service) be used now, for this business? One place, for questions, reading deliveries and voice:
 * something is connected, somebody agreed to what goes to it, and the month isn't used up.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Words, agree, nameOf, toAgree } from '../consent/consent';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { IntegrationKind } from '../integrations/integration.entity';
import { IntegrationsService, ResolvedIntegration } from '../integrations/integrations.service';
import { PROVIDERS } from '../integrations/providers';
import { SettingsService } from '../settings/settings.service';

export type Task = 'ai' | 'orders' | 'voice';
export const TASKS: Task[] = ['ai', 'orders', 'voice'];
/** Reading deliveries counts as a question. Recordings have a count of their own, as high as the questions. */
const TASK: Record<Task, { kind: IntegrationKind; count: 'used' | 'spoken'; none: string; what: string }> = {
  ai: { kind: IntegrationKind.AI, count: 'used', none: 'No AI is connected.', what: 'AI questions' },
  orders: { kind: IntegrationKind.AI, count: 'used', none: 'No AI is connected.', what: 'AI questions' },
  voice: { kind: IntegrationKind.SPEECH, count: 'spoken', none: 'No speech service is connected.', what: 'recordings' },
};
const MONTH = `(SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM') FROM organisation_settings WHERE tenant_id = $1)`;
export const labelOf = (p: ResolvedIntegration) => PROVIDERS[p.provider]?.label ?? p.provider;

@Injectable()
export class AiGate {
  constructor(private readonly db: DataSource, private readonly integrations: IntegrationsService, private readonly settings: SettingsService) {}

  /** What does this job now, and the words somebody still has to agree to. */
  async state(tenantId: string, task: Task): Promise<{ live: ResolvedIntegration | null; by: string | null; consent: Words | null }> {
    const live = await this.integrations.resolve(tenantId, TASK[task].kind);
    return { live, by: live && labelOf(live), consent: live ? await toAgree(this.db, { tenantId, business: true }, task) : null };
  }

  /** This month's questions; `of` null is no limit. */
  async left(tenantId: string): Promise<{ of: number; used: number } | null> {
    const [{ maxQuestions }, [row]] = await Promise.all([this.settings.getPlan(tenantId), this.db.query(`SELECT used FROM assistant_use WHERE tenant_id = $1 AND month = ${MONTH}`, [tenantId])]);
    return maxQuestions === null ? null : { of: maxQuestions, used: Math.min(row?.used ?? 0, maxQuestions) };
  }

  /** The service for one use, counted; or why there is none. Two people at once can't both take the last one. */
  async take(tenantId: string, task: Task): Promise<{ live: ResolvedIntegration | null; why: string }> {
    const { live, consent } = await this.state(tenantId, task), { none, count, what } = TASK[task];
    if (!live) return { live: null, why: none };
    if (consent) return { live: null, why: `Nobody has agreed yet to what goes to the ${task === 'voice' ? 'speech service' : 'AI'}.` };
    const { maxQuestions } = await this.settings.getPlan(tenantId);
    const [took] = await this.db.query(
      `INSERT INTO assistant_use AS u (tenant_id, month, ${count}) VALUES ($1, ${MONTH}, 1) ON CONFLICT (tenant_id, month) DO UPDATE SET ${count} = u.${count} + 1 WHERE $2::int IS NULL OR u.${count} < $2 RETURNING 1`, [tenantId, maxQuestions]);
    return took ? { live, why: '' } : { live: null, why: `The ${maxQuestions} ${what} of this month are used up.` };
  }

  async agree(user: AuthUser, task: Task, version: number) {
    await agree(this.db, { tenantId: user.tenantId, userId: user.userId, name: await nameOf(this.db, user) }, task, version);
  }
}
