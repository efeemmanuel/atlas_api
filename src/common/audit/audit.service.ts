/**
 * AuditService: the single way to write audit entries.
 *
 * Pass an EntityManager when you are inside a transaction, so the audit
 * entry is saved (or rolled back) together with the change it describes.
 */
import { Injectable } from '@nestjs/common';
import { markOutside } from '../database/retry';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuditLog } from './audit-log.entity';

export interface AuditEntry {
  tenantId?: string | null;
  actorUserId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  details?: Record<string, unknown>;
  ip?: string;
}

@Injectable()
export class AuditService {
  constructor(@InjectRepository(AuditLog) private readonly repo: Repository<AuditLog>) {}

  async record(entry: AuditEntry, manager?: EntityManager): Promise<void> {
    if (!manager) markOutside();
    const target = manager ? manager.getRepository(AuditLog) : this.repo;
    // save() handles the jsonb "details" column cleanly (insert()'s typing is too strict for jsonb).
    await target.save({
      tenantId: entry.tenantId ?? null,
      actorUserId: entry.actorUserId ?? null,
      action: entry.action,
      entityType: entry.entityType ?? null,
      entityId: entry.entityId ?? null,
      details: entry.details ?? null,
      ip: entry.ip ?? null,
    });
  }

  /** Many lines in one write, for one action over many records. */
  async recordMany(entries: AuditEntry[], manager?: EntityManager): Promise<void> {
    if (!entries.length) return;
    if (!manager) markOutside();
    const target = manager ? manager.getRepository(AuditLog) : this.repo;
    await target.save(entries.map((entry) => ({
      tenantId: entry.tenantId ?? null,
      actorUserId: entry.actorUserId ?? null,
      action: entry.action,
      entityType: entry.entityType ?? null,
      entityId: entry.entityId ?? null,
      details: entry.details ?? null,
      ip: entry.ip ?? null,
    })));
  }
}
