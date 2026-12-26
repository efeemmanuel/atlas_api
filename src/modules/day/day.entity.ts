/** The day a business got its last evening summary and morning message, so two servers never send one twice. */
import { Column, Entity } from 'typeorm';

@Entity('evening_summaries')
export class EveningSummary {
  @Column({ name: 'tenant_id', type: 'uuid', primary: true }) tenantId: string;
  @Column({ type: 'date' }) day: string;
}

@Entity('morning_messages')
export class MorningMessage {
  @Column({ name: 'tenant_id', type: 'uuid', primary: true }) tenantId: string;
  @Column({ type: 'date' }) day: string;
}
