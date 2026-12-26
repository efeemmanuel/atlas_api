/**
 * The request limit counts each signed-in person on their own. A whole office, or a mobile network, often shares one address: counted
 * together, busy colleagues would lock each other out. Without a valid token it counts the address, so made-up tokens gain nothing.
 * Counted in each server's memory: with several servers a person can make that many times more.
 */
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard } from '@nestjs/throttler';
import type { ThrottlerModuleOptions, ThrottlerStorage } from '@nestjs/throttler';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class FairThrottlerGuard extends ThrottlerGuard {
  private readonly jwt = new JwtService({});

  constructor(@InjectThrottlerOptions() options: ThrottlerModuleOptions, @InjectThrottlerStorage() storage: ThrottlerStorage, reflector: Reflector, private readonly config: ConfigService) {
    super(options, storage, reflector);
  }

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const token = /^Bearer (.+)$/i.exec(req.headers?.authorization ?? '')?.[1];
    if (token) {
      try {
        const { sub } = await this.jwt.verifyAsync<{ sub: string }>(token, { secret: this.config.getOrThrow<string>('JWT_ACCESS_SECRET') });
        if (sub) return `person:${sub}`;
      } catch {
        /* expired or made up: the address counts */
      }
    }
    return super.getTracker(req);
  }

  /** Read by people at the sign-in page, so in plain words. */
  protected async throwThrottlingException(): Promise<void> {
    throw new HttpException({ code: 'TOO_MANY_REQUESTS', message: 'Too many tries in a short time. Wait a minute and try again.' }, HttpStatus.TOO_MANY_REQUESTS);
  }
}
