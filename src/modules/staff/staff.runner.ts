/** Every minute: passes on the work of people who went out, and gives it back to those who returned. */
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AwayService } from './away.service';

@Injectable()
export class StaffRunner implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(StaffRunner.name);
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly away: AwayService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => void this.run(), 60_000);
    this.timer.unref();
  }
  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async run() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.away.tick();
    } catch (e) {
      this.logger.error(`Out of office failed: ${e}`);
    } finally {
      this.busy = false;
    }
  }
}
