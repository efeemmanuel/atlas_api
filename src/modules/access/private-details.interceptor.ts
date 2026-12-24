/** Hides private details in every answer (private-details.ts). Set in main.ts, outside the serializer, so it sees plain objects. */
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { map, Observable } from 'rxjs';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from './access.service';
import { dropMasked, hidePrivate, SECRETS } from './private-details';

@Injectable()
export class PrivateDetailsInterceptor implements NestInterceptor {
  constructor(private readonly access: AccessService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest();
    const user: AuthUser | undefined = req.user;
    // Public pages choose what they show themselves; Atlas's own screens have their own permissions.
    if (!user?.tenantId) return next.handle();
    const sees = await this.access.sees(user);
    user.hidden = SECRETS.filter((s) => sees.get(s) !== 'all');
    if (user.hidden.length) dropMasked(req.body);
    return next.handle().pipe(map((data) => hidePrivate(data, req.path, sees, user.userId)));
  }
}
