/**
 * ChainService: tamper evidence for custody records.
 *
 * Each confirmed handover and each delivery custody record is linked into a per-business chain:
 *   hash = SHA-256(previous hash + the record's content as canonical JSON)
 * verify() rebuilds every hash from the records as they are now. A record edited directly in the
 * database no longer matches its hash, and everything after it is flagged too.
 *
 * Links are written inside the same transaction as the record, under a per-business advisory lock,
 * so two handovers confirmed at once can't both take the same place in the chain.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import { CustodyRecord } from '../pod/pod.entity';
import { ChainLink, Handover } from './handover.entity';

const GENESIS = '0'.repeat(64);
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** JSON with keys sorted at every level, so the same content always gives the same text. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value as object)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

/** What is fingerprinted for each kind of record (only facts that must never change). */
export const fingerprintOf = {
  handover: (h: Handover) => ({
    id: h.id,
    stage: h.stage,
    sourceId: h.sourceId,
    resultId: h.resultId,
    lines: h.lines.map((l) => ({ key: l.key, productId: l.productId, agreed: l.agreed ?? null })),
    makerId: h.makerId,
    checkerId: h.checkerId,
    // Only where there is one, so older fingerprints stay as they are.
    ...(h.supervisorId && { supervisorId: h.supervisorId, supervisorNote: h.supervisorNote }),
    confirmedAt: h.confirmedAt,
  }),
  custody_record: (c: CustodyRecord) => ({
    id: c.id,
    shipmentId: c.shipmentId,
    kind: c.kind,
    lines: c.lines.map((l) => ({ shipmentLineId: l.shipmentLineId, quantity: l.quantity, reason: l.reason ?? null })),
    receiverName: c.receiverName,
    proofMethod: c.proofMethod,
    actorId: c.actorId,
    correctsId: c.correctsId,
  }),
};
export type ChainRecordType = keyof typeof fingerprintOf;

@Injectable()
export class ChainService {
  constructor(@InjectRepository(ChainLink) private readonly links: Repository<ChainLink>) {}

  /** Adds the record to the business's chain. Call inside the transaction that saves the record. */
  async append(manager: EntityManager, tenantId: string, type: ChainRecordType, record: Handover | CustodyRecord) {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`custody_chain:${tenantId}`]);
    const last = await manager.findOne(ChainLink, { where: { tenantId }, order: { seq: 'DESC' } });
    const prevHash = last?.hash ?? GENESIS;
    const hash = sha256(prevHash + canonical((fingerprintOf[type] as (r: unknown) => unknown)(record)));
    await manager.save(manager.create(ChainLink, { tenantId, seq: (last?.seq ?? 0) + 1, recordType: type, recordId: record.id, prevHash, hash }));
  }

  /** Rebuilds every hash from today's records. ok = nothing was changed or removed. */
  async verify(tenantId: string) {
    const links = await this.links.find({ where: { tenantId }, order: { seq: 'ASC' } });
    const handoverIds = links.filter((l) => l.recordType === 'handover').map((l) => l.recordId);
    const custodyIds = links.filter((l) => l.recordType === 'custody_record').map((l) => l.recordId);
    const m = this.links.manager;
    const [handovers, custody] = await Promise.all([
      handoverIds.length ? m.findByIds(Handover, handoverIds) : [],
      custodyIds.length ? m.findByIds(CustodyRecord, custodyIds) : [],
    ]);
    const records = new Map<string, Handover | CustodyRecord>([...handovers, ...custody].map((r) => [r.id, r]));

    const problems: { seq: number; recordType: string; recordId: string; problem: string }[] = [];
    let prev = GENESIS;
    for (const link of links) {
      const record = records.get(link.recordId);
      if (link.prevHash !== prev) problems.push({ seq: link.seq, recordType: link.recordType, recordId: link.recordId, problem: 'chain broken (a link was removed or reordered)' });
      if (!record) {
        problems.push({ seq: link.seq, recordType: link.recordType, recordId: link.recordId, problem: 'record missing' });
      } else {
        const expected = sha256(link.prevHash + canonical((fingerprintOf[link.recordType as ChainRecordType] as (r: unknown) => unknown)(record)));
        if (expected !== link.hash) problems.push({ seq: link.seq, recordType: link.recordType, recordId: link.recordId, problem: 'record changed after it was confirmed' });
      }
      prev = link.hash;
    }
    return { ok: problems.length === 0, records: links.length, problems };
  }
}
