/**
 * client_links: a client's own page (/s/<token>), one address per client. Whoever has it sees that client's deliveries and money, so it can be renewed or closed.
 * delivery_requests: a delivery the client typed there. It is only a wish until the office accepts it; then it becomes a delivery (shipment_id).
 */
import { Column, Entity, Index } from 'typeorm';
import { TenantBaseEntity } from '../../common/entities/base.entity';
import type { RequestDto } from './client-links.dto';

@Entity('client_links')
export class ClientLink extends TenantBaseEntity {
  @Index({ unique: true })
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  @Index({ unique: true })
  @Column({ length: 43 })
  token: string;
}

export const REQUEST_STATUS = ['waiting', 'accepted', 'refused', 'withdrawn'] as const;
export type RequestStatus = (typeof REQUEST_STATUS)[number];

@Entity('delivery_requests')
@Index(['tenantId', 'status'])
export class DeliveryRequest extends TenantBaseEntity {
  @Index()
  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId: string;

  /** The branch that sees it: the client's own, else the main one. */
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  /** As they typed it. Never a price: that is the office's. */
  @Column({ type: 'jsonb' })
  details: RequestDto;

  @Column({ type: 'varchar', length: 10, default: 'waiting' })
  status: RequestStatus;

  @Column({ name: 'shipment_id', type: 'uuid', nullable: true })
  shipmentId: string | null;

  /** Why the office refused it; the client reads this. */
  @Column({ type: 'varchar', length: 300, nullable: true })
  reason: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;
}
