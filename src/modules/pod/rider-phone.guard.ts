/**
 * A rider's page opens on one phone only (rider_pages.phone_hash). This stands in front of everything done from it: the page's own routes,
 * and every delivery opened from it (/delivery-links/<page key>.<delivery id>). A link to one delivery has no phone and passes.
 * The web app keeps the phone's key in a cookie no page can read, and sends it as x-rider-phone.
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { linkHash } from '../../common/link-key';
import { PodErrors } from './pod.errors';

export const PHONE_HEADER = 'x-rider-phone';
export const PAGE_KEY = /^[\w-]{32}$/;

@Injectable()
export class RiderPhoneGuard implements CanActivate {
  constructor(private readonly db: DataSource) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest(), page = String(req.params.token ?? '').split('.')[0];
    if (!PAGE_KEY.test(page)) return true;
    const [x] = await this.db.query('SELECT phone_hash AS phone FROM rider_pages WHERE token_hash = $1', [linkHash(page)]);
    if (!x) return true; // not a rider's page: whoever looks it up says so
    if (!x.phone) throw PodErrors.phoneFirst();
    if (x.phone !== linkHash(String(req.headers[PHONE_HEADER] ?? ''))) throw PodErrors.otherPhone();
    return true;
  }
}
