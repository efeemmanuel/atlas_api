/** Every minute: moves the steps whose real event happened. Safe with several servers running (each job is locked while it moves). */
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunsService } from './runs.service';

@Injectable()
export class ProcessesRunner implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ProcessesRunner.name);
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly runs: RunsService,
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
    if (this.busy) return; // a slow minute: the next one takes over
    this.busy = true;
    try {
      await this.runs.syncAll();
    } catch (e) {
      this.logger.error(`Moving process steps failed: ${e}`);
    } finally {
      this.busy = false;
    }
  }
}
