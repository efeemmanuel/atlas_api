/**
 * Running numbers per business, e.g. CUS-00001, CUS-00002 (later ORD-..., INV-...).
 *
 * One row per (business, prefix). next() bumps it in a single SQL statement,
 * so two people saving at the same moment never get the same number.
 */
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Column, DataSource, Entity, EntityManager, PrimaryColumn } from 'typeorm';

@Entity('tenant_sequences')
export class TenantSequence {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @PrimaryColumn({ length: 10 })
  prefix: string;

  @Column({ type: 'int', default: 0 })
  value: number;
}

@Injectable()
export class SequencesService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** next('t-1', 'CUS') -> "CUS-00001". Pass a manager to run inside a transaction. */
  async next(tenantId: string, prefix: string, manager?: EntityManager): Promise<string> {
    const rows: { value: number }[] = await (manager ?? this.dataSource).query(
      `INSERT INTO tenant_sequences (tenant_id, prefix, value) VALUES ($1, $2, 1)
       ON CONFLICT (tenant_id, prefix) DO UPDATE SET value = tenant_sequences.value + 1
       RETURNING value`,
      [tenantId, prefix],
    );
    return `${prefix}-${String(rows[0].value).padStart(5, '0')}`;
  }
}
