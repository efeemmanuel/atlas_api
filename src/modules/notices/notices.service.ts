/** NoticesService: tells people something, behind their bell and by email. A message that can't go out never stops the work it is about. */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, In, IsNull } from 'typeorm';
import { MessagingService } from '../integrations/senders.service';
import { ATLAS, Notice } from './notice.entity';

export interface Tell { title: string; detail?: string; href: string; /** Also by email. */ email?: boolean }

const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

@Injectable()
export class NoticesService {
  private readonly logger = new Logger(NoticesService.name);

  constructor(
    private readonly db: DataSource,
    private readonly messaging: MessagingService,
    private readonly config: ConfigService,
  ) {}

  /** `userIds` may hold blanks and doubles. Only people who can still sign in are told. */
  async tell(tenantId: string, userIds: (string | null | undefined)[], what: Tell): Promise<void> {
    try {
      const ids = [...new Set(userIds.filter((x): x is string => !!x))];
      if (!ids.length) return;
      const people: { id: string; name: string; email: string }[] =
        tenantId === ATLAS
          ? await this.db.query(`SELECT id, full_name AS name, email FROM platform_admins WHERE active AND id = ANY($1::uuid[])`, [ids])
          : await this.db.query(`SELECT id, full_name AS name, email FROM users WHERE tenant_id = $1 AND status = 'active' AND id = ANY($2::uuid[])`, [tenantId, ids]);
      if (!people.length) return;
      await this.db.getRepository(Notice).insert(people.map((p) => ({ tenantId, userId: p.id, title: cut(what.title, 160), detail: cut(what.detail ?? '', 300), href: what.href })));
      if (!what.email) return;
      const url = `${(this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001').replace(/\/$/, '')}${what.href}`;
      // Nobody waits for the post: the answer goes back while the emails leave.
      void Promise.all(people.map((p) => this.messaging.email(tenantId, p.email, what.title, `<p>Hello ${html(p.name)},</p><p><strong>${html(what.title)}</strong>${what.detail ? `<br>${html(what.detail)}` : ''}</p><p><a href="${html(url)}">Open it in Atlas</a></p>`)))
        .catch((e) => this.logger.error(`Emailing a notice failed: ${e}`));
    } catch (e) {
      this.logger.error(`Telling people "${what.title}" failed: ${e}`);
    }
  }

  async unread(tenantId: string, userId: string, limit = 8): Promise<{ total: number; rows: Notice[] }> {
    const [rows, total] = await this.db.getRepository(Notice).findAndCount({ where: { tenantId, userId, readAt: IsNull() }, order: { createdAt: 'DESC' }, take: limit });
    return { rows, total };
  }

  /** One, some, or (without ids) everything of this person. */
  async read(tenantId: string, userId: string, ids?: string[]): Promise<void> {
    await this.db.getRepository(Notice).update({ tenantId, userId, readAt: IsNull(), ...(ids && { id: In(ids) }) }, { readAt: new Date() });
  }
}
