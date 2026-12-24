/**
 * HandoversService: maker-checker at every handover, blocked until the counts agree.
 *
 *   start        the maker opens a handover for a step and enters round-1 counts (no stock moves)
 *   check        a different person enters a blind count. Agree: the real action runs (production
 *                posts / transfer dispatches / transfer is received / shipment dispatches), in one
 *                transaction, and the handover is linked into the fingerprint chain.
 *                Differ: COUNTS_DIFFER, the handover goes to recount (next round) for both.
 *   recount      in a recount round maker and checker each count again (either order); when both
 *                are in, they're compared the same way.
 *   cancel       before confirmation, with a reason. Nothing moves.
 *
 * Blind: nobody sees anyone else's figures until the handover is confirmed; a mismatch reveals only
 * which line numbers differ. Stock movements are recorded as the maker's; the checker is on the handover.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { BranchScope } from '../access/access.service';
import { round3, StockService } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { CreateProductionDto } from '../production/dto/production.dto';
import { ProductionService } from '../production/production.service';
import { Shipment, ShipmentLine, ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Transfer, TransferLine, TransferStatus } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { ChainService } from './chain.service';
import { CustodyErrors } from './custody.errors';
import { CountLineDto, ListHandoversQuery, StartHandoverDto } from './dto/handover.dto';
import { CountLine, Handover, HandoverCount, HandoverLine, HandoverStage, HandoverStatus } from './handover.entity';

const OPEN = [HandoverStatus.AWAITING_CHECK, HandoverStatus.RECOUNT];
const Stage = HandoverStage;

@Injectable()
export class HandoversService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Handover) private readonly handovers: Repository<Handover>,
    @InjectRepository(HandoverCount) private readonly counts: Repository<HandoverCount>,
    private readonly production: ProductionService,
    private readonly transfers: TransfersService,
    private readonly shipments: ShipmentsService,
    private readonly stock: StockService,
    private readonly locations: LocationsService,
    private readonly chain: ChainService,
    private readonly sequences: SequencesService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================== reads

  async list(user: AuthUser, q: ListHandoversQuery, scope: BranchScope = 'all') {
    const base = {
      tenantId: user.tenantId,
      ...(scope !== 'all' && { branchId: In(scope) }),
      ...(q.stage && { stage: q.stage }),
      ...(q.sourceId && { sourceId: q.sourceId }),
      status: q.status ?? (q.mine ? In(OPEN) : undefined),
    };
    if (!base.status) delete (base as { status?: unknown }).status;
    const [rows, total] = await this.handovers.findAndCount({ where: base, order: { createdAt: 'DESC' }, skip: (q.page - 1) * q.limit, take: q.limit });
    let data = rows;
    if (q.mine) {
      const done = await this.counts.find({ where: { tenantId: user.tenantId, handoverId: In(rows.map((r) => r.id).concat('00000000-0000-0000-0000-000000000000')) } });
      data = rows.filter((h) => this.waitingFor(h, user.userId, done.filter((c) => c.handoverId === h.id && c.round === h.round)));
    }
    return { data: data.map((h) => this.view(h)), total: q.mine ? data.length : total, page: q.page, limit: q.limit };
  }

  /** Figures are shown only once confirmed; before that, who has counted in each round and when. */
  async get(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const h = await this.find(this.handovers.manager, user.tenantId, id, scope);
    const counts = await this.counts.find({ where: { tenantId: user.tenantId, handoverId: id }, order: { round: 'ASC', countedAt: 'ASC' } });
    const confirmed = h.status === HandoverStatus.CONFIRMED;
    return {
      ...this.view(h),
      counts: counts.map((c) => ({
        round: c.round,
        role: c.role,
        userId: c.userId,
        countedAt: c.countedAt,
        // Your own count you can always see; anyone else's only after confirmation.
        ...(confirmed || c.userId === user.userId ? { lines: c.lines } : {}),
      })),
    };
  }

  // ================================================================= writes

  async start(user: AuthUser, dto: StartHandoverDto, scope: BranchScope = 'all') {
    const setup = await this.setupFor(user, dto, scope);
    const lines = checkCounts(setup.lines, dto.lines);
    const id = await this.dataSource.transaction(async (manager) => {
      if (setup.sourceId && (await manager.exists(Handover, { where: { tenantId: user.tenantId, stage: dto.stage, sourceId: setup.sourceId, status: In(OPEN) } }))) {
        throw CustodyErrors.alreadyOpen();
      }
      const h = await manager.save(
        manager.create(Handover, {
          tenantId: user.tenantId,
          number: await this.sequences.next(user.tenantId, 'HND', manager),
          stage: dto.stage,
          sourceId: setup.sourceId,
          branchId: setup.branchId,
          locationId: setup.locationId,
          lines: setup.lines,
          payload: setup.payload,
          makerId: user.userId,
        }),
      );
      await manager.save(manager.create(HandoverCount, { tenantId: user.tenantId, handoverId: h.id, round: 1, role: 'maker', userId: user.userId, lines }));
      return h.id;
    });
    await this.record(user, 'handover.started', id, { stage: dto.stage, sourceId: setup.sourceId });
    return this.get(user, id);
  }

  /** The checker's blind count (round 1), or either person's recount in later rounds. */
  async count(user: AuthUser, id: string, given: CountLineDto[], role: 'maker' | 'checker', scope: BranchScope = 'all') {
    let mismatch: Error | null = null;
    await this.dataSource.transaction(async (manager) => {
      const h = await this.find(manager, user.tenantId, id, scope, true);
      if (!OPEN.includes(h.status)) throw CustodyErrors.invalidStatus(h.number, h.status, 'counted');
      if (role === 'checker') {
        if (user.userId === h.makerId) throw CustodyErrors.samePerson();
        if (h.checkerId && h.checkerId !== user.userId) throw CustodyErrors.notYourTurn('Another person is the checker on this handover.');
      } else if (user.userId !== h.makerId) {
        throw CustodyErrors.notYourTurn('Only the maker who started this handover enters the maker count.');
      }
      const inRound = await manager.find(HandoverCount, { where: { tenantId: user.tenantId, handoverId: id, round: h.round } });
      if (inRound.some((c) => c.role === role)) throw CustodyErrors.notYourTurn(`You have already counted in round ${h.round}. Waiting for the ${role === 'maker' ? 'checker' : 'maker'}.`);

      const lines = checkCounts(h.lines, given);
      const mine = await manager.save(manager.create(HandoverCount, { tenantId: user.tenantId, handoverId: id, round: h.round, role, userId: user.userId, lines }));
      if (role === 'checker' && !h.checkerId) h.checkerId = user.userId;
      const other = inRound.find((c) => c.role !== role);
      if (!other) {
        await manager.save(h);
        return;
      }

      // Both counts are in for this round: compare.
      const maker = role === 'maker' ? mine : other;
      const checker = role === 'checker' ? mine : other;
      const differ = h.lines.filter((l) => qtyOf(maker.lines, l.key) !== qtyOf(checker.lines, l.key)).map((l) => l.lineNumber);
      if (differ.length) {
        Object.assign(h, { status: HandoverStatus.RECOUNT, round: h.round + 1, mismatchedLines: differ });
        await manager.save(h);
        mismatch = CustodyErrors.countsDiffer(h.number, differ, h.round);
        return;
      }
      await this.confirmIn(manager, user, h, maker, checker);
    });
    if (mismatch) {
      await this.record(user, 'handover.counts_differ', id);
      throw mismatch;
    }
    return this.get(user, id);
  }

  async cancel(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw CustodyErrors.cancelReasonRequired();
    const h = await this.find(this.handovers.manager, user.tenantId, id, scope);
    if (!OPEN.includes(h.status)) throw CustodyErrors.invalidStatus(h.number, h.status, 'cancelled');
    await this.handovers.update({ id }, { status: HandoverStatus.CANCELLED, cancelledBy: user.userId, cancelReason: reason });
    await this.record(user, 'handover.cancelled', id, { reason });
    return this.get(user, id);
  }

  // ================================================================ helpers

  /** Agreed: run the real action as the maker, record what was agreed, link into the chain. */
  private async confirmIn(manager: EntityManager, user: AuthUser, h: Handover, maker: HandoverCount, checker: HandoverCount) {
    const makerUser: AuthUser = { tenantId: h.tenantId, userId: h.makerId, email: '' };
    const agreed = (key: string) => qtyOf(maker.lines, key)!;
    const reason = (key: string) => maker.lines.find((l) => l.key === key)?.reason || checker.lines.find((l) => l.key === key)?.reason || undefined;

    switch (h.stage) {
      case Stage.PRODUCTION: {
        const receipt = await this.production.createIn(manager, makerUser, { ...(h.payload as unknown as CreateProductionDto), quantity: agreed('main') });
        h.resultId = receipt.id;
        break;
      }
      case Stage.TRANSFER_DISPATCH:
        await this.transfers.dispatchIn(manager, makerUser, h.sourceId!, { lines: h.lines.map((l) => ({ lineId: l.key, quantity: agreed(l.key) })) });
        h.resultId = h.sourceId;
        break;
      case Stage.TRANSFER_RECEIVE:
        await this.transfers.receiveIn(manager, makerUser, h.sourceId!, { lines: h.lines.map((l) => ({ lineId: l.key, quantity: agreed(l.key), shortfallReason: reason(l.key) })) });
        h.resultId = h.sourceId;
        break;
      case Stage.SHIPMENT_LOADING:
        await this.shipments.dispatchIn(manager, makerUser, h.sourceId!, h.lines.map((l) => ({ lineId: l.key, quantity: agreed(l.key) })));
        h.resultId = h.sourceId;
        break;
    }
    h.lines = h.lines.map((l) => ({ ...l, agreed: agreed(l.key) }));
    Object.assign(h, { status: HandoverStatus.CONFIRMED, confirmedAt: new Date(), mismatchedLines: [] });
    await manager.save(h);
    await this.chain.append(manager, h.tenantId, 'handover', h);
    await this.record(user, 'handover.confirmed', h.id, { stage: h.stage, round: h.round, makerId: h.makerId, checkerId: h.checkerId });
  }

  /** What each stage counts, where (for scope), and that the step is open right now. */
  private async setupFor(user: AuthUser, dto: StartHandoverDto, scope: BranchScope) {
    const t = user.tenantId;
    switch (dto.stage) {
      case Stage.PRODUCTION: {
        if (!dto.production) throw CustodyErrors.productionRequired();
        const location = await this.locations.assertActiveLocation(t, dto.production.locationId, scope);
        // The maker's count is the quantity (whatever was put in production.quantity is ignored).
        const counted = dto.lines.find((l) => l.key === 'main')?.quantity ?? 0;
        await this.stock.checkIncomingLine(t, { ...dto.production, quantity: counted });
        const { quantity: _q, ...payload } = dto.production;
        return {
          sourceId: null,
          branchId: location.branchId,
          locationId: location.id,
          payload: payload as Record<string, unknown>,
          lines: [{ key: 'main', lineNumber: 1, productId: dto.production.productId }] as HandoverLine[],
        };
      }
      case Stage.TRANSFER_DISPATCH:
      case Stage.TRANSFER_RECEIVE: {
        if (!dto.transferId) throw CustodyErrors.sourceRequired();
        const tr = await this.dataSource.getRepository(Transfer).findOne({ where: { id: dto.transferId, tenantId: t } });
        const sending = dto.stage === Stage.TRANSFER_DISPATCH;
        const branchId = tr && (sending ? tr.sourceBranchId : tr.destinationBranchId);
        if (!tr || (scope !== 'all' && !scope.includes(branchId!))) throw CustodyErrors.notFound();
        const needed = sending ? TransferStatus.CONFIRMED : TransferStatus.DISPATCHED;
        if (tr.status !== needed) throw CustodyErrors.stepNotOpen(tr.number, tr.status);
        const lines = await this.dataSource.getRepository(TransferLine).find({ where: { tenantId: t, transferId: tr.id }, order: { lineNumber: 'ASC' } });
        return {
          sourceId: tr.id,
          branchId: branchId!,
          locationId: sending ? tr.sourceLocationId : tr.destinationLocationId,
          payload: null,
          lines: lines.map((l) => ({ key: l.id, lineNumber: l.lineNumber, productId: l.productId })),
        };
      }
      case Stage.SHIPMENT_LOADING: {
        if (!dto.shipmentId) throw CustodyErrors.sourceRequired();
        const s = await this.dataSource.getRepository(Shipment).findOne({ where: { id: dto.shipmentId, tenantId: t } });
        if (!s || (scope !== 'all' && !scope.includes(s.branchId))) throw CustodyErrors.notFound();
        if (s.status !== ShipmentStatus.ASSIGNED && s.status !== ShipmentStatus.READY) throw CustodyErrors.stepNotOpen(s.number, s.status);
        const lines = await this.dataSource.getRepository(ShipmentLine).find({ where: { tenantId: t, shipmentId: s.id }, order: { lineNumber: 'ASC' } });
        return {
          sourceId: s.id,
          branchId: s.branchId,
          locationId: s.originLocationId,
          payload: null,
          lines: lines.map((l) => ({ key: l.id, lineNumber: l.lineNumber, productId: l.productId, description: l.description })),
        };
      }
    }
  }

  /** Is this handover waiting for `userId` in its current round? */
  private waitingFor(h: Handover, userId: string, roundCounts: HandoverCount[]) {
    if (!OPEN.includes(h.status)) return false;
    const has = (role: string) => roundCounts.some((c) => c.role === role);
    if (userId === h.makerId) return !has('maker');
    if (h.checkerId) return h.checkerId === userId && !has('checker');
    return !has('checker'); // anyone else may be the checker
  }

  /** The handover without anything that would give the count away. */
  private view(h: Handover) {
    const confirmed = h.status === HandoverStatus.CONFIRMED;
    return { ...h, lines: h.lines.map((l) => (confirmed ? l : { key: l.key, lineNumber: l.lineNumber, productId: l.productId, description: l.description })) };
  }

  private async find(manager: EntityManager, tenantId: string, id: string, scope: BranchScope, lock = false) {
    const h = await manager.findOne(Handover, { where: { id, tenantId }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
    if (!h || (scope !== 'all' && !scope.includes(h.branchId))) throw CustodyErrors.notFound();
    return h;
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'handover', entityId: id, details });
  }
}

/** Every line counted once, nothing extra. */
function checkCounts(lines: HandoverLine[], given: CountLineDto[]): CountLine[] {
  for (const g of given) if (!lines.some((l) => l.key === g.key)) throw CustodyErrors.unknownLine(g.key);
  return lines.map((l) => {
    const g = given.find((x) => x.key === l.key);
    if (!g) throw CustodyErrors.countMissing(l.lineNumber);
    return { key: l.key, quantity: round3(g.quantity), reason: g.reason ?? null };
  });
}

function qtyOf(lines: CountLine[], key: string) {
  return lines.find((l) => l.key === key)?.quantity;
}
