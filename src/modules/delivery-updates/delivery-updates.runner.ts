/** Every minute: works out arrival times again, then tells customers what is due. Safe with several servers running (each message is taken once). */
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ArrivalsService } from '../tracking/arrivals.service';
import { DeliveryUpdatesService } from './delivery-updates.service';

@Injectable()
export class DeliveryUpdatesRunner implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DeliveryUpdatesRunner.name);
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly arrivals: ArrivalsService,
    private readonly updates: DeliveryUpdatesService,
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
      await this.arrivals.refresh();
      await this.updates.tellAll();
    } catch (e) {
      this.logger.error(`Delivery updates failed: ${e}`);
    } finally {
      this.busy = false;
    }
  }
}
