/** Tells the people who run Atlas when there is no good backup of the last day. A backup that quietly stopped is only missed when it is needed. */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { BACKUP } from '../../backup/backup';
import { JobsService } from '../../common/jobs/jobs.service';
import { ATLAS } from '../notices/notice.entity';
import { NoticesService } from '../notices/notices.service';

const TITLE = 'There is no backup of the last day';

@Injectable()
export class BackupWatch implements OnModuleInit {
  constructor(private readonly db: DataSource, private readonly config: ConfigService, private readonly notices: NoticesService, private readonly jobs: JobsService) {}

  onModuleInit() {
    this.jobs.every('backup.watch', 3_600_000, () => this.look());
  }

  /** Two hours of room for a night that starts late or takes long. Said once a day, to everybody of the team. */
  async look() {
    if (this.config.get('NODE_ENV') !== 'production') return;
    const [x] = await this.db.query(
      `SELECT b.last_ok_at AS "at", b.last_error AS wrong, coalesce(b.last_ok_at > now() - interval '26 hours', false) AS good,
              EXISTS (SELECT 1 FROM notices WHERE tenant_id = $2 AND title = $3 AND created_at > now() - interval '23 hours') AS said
         FROM (SELECT 1) one LEFT JOIN background_timers b ON b.name = $1`, [BACKUP, ATLAS, TITLE]);
    if (x.good || x.said) return;
    const admins: { id: string }[] = await this.db.query('SELECT id FROM platform_admins WHERE active');
    const last = x.at ? `The last good one is from ${new Date(x.at).toISOString().slice(0, 16).replace('T', ' ')} (UTC).` : 'There has never been one.';
    await this.notices.tell(ATLAS, admins.map((a) => a.id), { title: TITLE, detail: `${last}${x.wrong ? ` It said: ${x.wrong}` : ''}`, href: '/platform', email: true });
  }
}
