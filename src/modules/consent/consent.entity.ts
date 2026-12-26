/**
 * consent_texts   what people are asked to agree to, by kind and version. Written by the Atlas team; a version is never changed, only followed by a new one.
 * consents        who agreed to which version, and when. Never changed or deleted.
 */
import { Column, Entity, Index } from 'typeorm';
import { BaseEntity, TenantBaseEntity } from '../../common/entities/base.entity';

export const CONSENT_KINDS = ['terms', 'location', 'bus_location', 'ai'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

@Entity('consent_texts')
@Index(['kind', 'version'], { unique: true })
export class ConsentText extends BaseEntity {
  @Column({ length: 20 }) kind: ConsentKind;
  @Column({ type: 'int' }) version: number;
  @Column({ length: 150 }) title: string;
  @Column({ type: 'text' }) body: string;
  /** What is different, in a line, for whoever agreed before. */
  @Column({ length: 300, default: '' }) note: string;
  @Column({ name: 'created_by', type: 'uuid' }) createdBy: string;
}

@Entity('consents')
@Index(['tenantId', 'userId', 'kind', 'version'], { unique: true, where: 'user_id IS NOT NULL' })
@Index(['linkId', 'kind', 'version'], { unique: true, where: 'link_id IS NOT NULL' })
@Index(['tenantId', 'kind', 'version'])
export class Consent extends TenantBaseEntity {
  @Column({ length: 20 }) kind: ConsentKind;
  /** 0 = the words Atlas came with (consent.words.ts). */
  @Column({ type: 'int' }) version: number;
  /** Somebody who signs in. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true }) userId: string | null;
  /** A driver, who only has a link: of a delivery, or of a bus trip. */
  @Column({ name: 'link_id', type: 'uuid', nullable: true }) linkId: string | null;
  /** The name as it was that day. */
  @Column({ length: 200 }) name: string;
}

export const CONSENT_ENTITIES = [ConsentText, Consent];
