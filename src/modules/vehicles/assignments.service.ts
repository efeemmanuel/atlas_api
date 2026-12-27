/** Adds to lists of drivers or vehicles who is assigned to what, and who is out right now, as far as the person asking may see. */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { withAssigned } from './assigned';
import { withNow } from './on-the-road';

@Injectable()
export class AssignmentsService {
  constructor(private readonly db: DataSource, private readonly access: AccessService) {}

  async assigned<T extends { id: string }>(user: AuthUser, by: 'driver' | 'vehicle', rows: T[]) {
    return withAssigned(this.db, user.tenantId, by, rows, await this.access.getAccess(user.tenantId, user.userId));
  }

  /** Assigned, and who is out now. The rights are read once for both. */
  async now<T extends { id: string }>(user: AuthUser, by: 'driver' | 'vehicle', rows: T[]) {
    const rights = await this.access.getAccess(user.tenantId, user.userId);
    return withNow(this.db, user.tenantId, by, await withAssigned(this.db, user.tenantId, by, rows, rights), rights);
  }
}
