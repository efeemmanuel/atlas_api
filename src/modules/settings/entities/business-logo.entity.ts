/** business_logos: the picture of a business's logo, kept in Atlas so nobody needs a file storage service for it. `organisation_settings.logo_url` holds its address. */
import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('business_logos')
export class BusinessLogo {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  /** A PNG, made small in the browser. */
  @Column({ type: 'bytea' })
  image: Buffer;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
