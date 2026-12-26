/** TenantSequence: the last number given out, one row per business and prefix. */
import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('tenant_sequences')
export class TenantSequence {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @PrimaryColumn({ length: 10 })
  prefix: string;

  @Column({ type: 'int', default: 0 })
  value: number;
}
