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
 *   settle       (setting supervisorAfter) after so many differences a third person counts, blind too, and that count
 *                decides. The owners are told the figures.
 *   cancel       before confirmation, with a reason. Nothing moves. Once the counts differed, only a supervisor who took
 *                no part can do it, so a difference can't be made to disappear.
 *
 * Settings: countStagesApart (nobody counts the same goods at two stages, nor a driver their own load) and pickChecker
 * (Atlas picks who checks, by chance, and doesn't tell the maker who). See CountersService. `tick` picks somebody else when
 * the first doesn't come. Starting again after a cancel keeps the same checker, so cancelling is no way to get another one.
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
import { SettingsService } from '../settings/settings.service';
import { NoticesService } from '../notices/notices.service';
import { OperationalSettings } from '../settings/entities/organisation-settings.entity';
import { AccessService, BranchScope } from '../access/access.service';
import { round3, StockService } from '../inventory/stock.service';
import { LocationsService } from '../locations/locations.service';
import { CreateProductionDto } from '../production/dto/production.dto';
import { OrderLine } from '../orders/order.entity';
import { ProductionService } from '../production/production.service';
import { Shipment, ShipmentLine, ShipmentStatus } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { Transfer, TransferLine, TransferStatus } from '../transfers/transfer.entity';
import { TransfersService } from '../transfers/transfers.service';
import { ChainService } from './chain.service';
import { CountersService, Place } from './counters.service';
import { CustodyErrors } from './custody.errors';
import { CountLineDto, ListHandoversQuery, StartHandoverDto } from './dto/handover.dto';
import { CountLine, Handover, HandoverCount, HandoverLine, HandoverStage, HandoverStatus, Pick } from './handover.entity';

const OPEN = [HandoverStatus.AWAITING_CHECK, HandoverStatus.RECOUNT, HandoverStatus.NEEDS_SUPERVISOR];
type Role = HandoverCount['role'];
const STAGE_WORDS: Record<HandoverStage, string> = { production: 'production', transfer_dispatch: 'transfer leaving', transfer_receive: 'transfer arriving', shipment_loading: 'shipment loading' };
const href = (id: string) => `/handovers/${id}`;
const covers = (s: BranchScope | undefined, branchId: string) => s === 'all' || !!s?.includes(branchId);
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
    private readonly counters: CountersService,
    private readonly settings: SettingsService,
    private readonly access: AccessService,
    private readonly notices: NoticesService,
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
    if (q.mine && rows.length) {
      const done = await this.counts.find({ where: { tenantId: user.tenantId, handoverId: In(rows.map((r) => r.id)) } });
      const turns = await Promise.all(rows.map((h) => this.turn(user, h, done.filter((c) => c.handoverId === h.id))));
      data = rows.filter((_, i) => turns[i].role);
    }
    const names = await this.names(user.tenantId, data.map((h) => h.makerId));
    return { data: data.map((h) => ({ ...this.view(user, h), makerName: names.get(h.makerId) ?? null })), total: q.mine ? data.length : total, page: q.page, limit: q.limit };
  }

  /** Figures are shown only once confirmed; before that, who has counted in each round and when. */
  async get(user: AuthUser, id: string, scope: BranchScope = 'all') {
    const h = await this.find(this.handovers.manager, user.tenantId, id, scope);
    const counts = await this.counts.find({ where: { tenantId: user.tenantId, handoverId: id }, order: { round: 'ASC', countedAt: 'ASC' } });
    const confirmed = h.status === HandoverStatus.CONFIRMED;
    const { role, why } = await this.turn(user, h, counts);
    const decides = await this.decides(user, h);
    const view = this.view(user, h);
    const secret = this.hidesChecker(user, h);
    const picks = confirmed || decides ? h.picks : [];
    const names = await this.names(user.tenantId, [h.makerId, h.supervisorId, h.cancelledBy, view.checkerId, view.pickedId, ...(secret ? [] : counts.map((c) => c.userId)), ...picks.flatMap((p) => [p.userId, p.by])]);
    const waitsForCheck = h.status === HandoverStatus.AWAITING_CHECK && !!h.pickedId;
    return {
      ...view,
      counts: counts.map((c) => ({
        round: c.round,
        role: c.role,
        userId: secret && c.role === 'checker' ? null : c.userId,
        countedAt: c.countedAt,
        // Your own count you can always see; anyone else's only after confirmation.
        ...(confirmed || c.userId === user.userId ? { lines: c.lines } : {}),
      })),
      picks,
      /** Names of everyone mentioned above, for people who may not open the staff list. */
      people: Object.fromEntries(names),
      /** What this person can do now: count as maker, checker or supervisor; ask for somebody else; cancel. `why`: why they can't count. */
      you: {
        count: role, why,
        swap: waitsForCheck && (h.pickedId === user.userId || decides),
        cancel: OPEN.includes(h.status) && (decides || (!(await this.locked(h)) && covers((await this.rights(user)).get('handovers.make'), h.branchId))),
      },
    };
  }

  // ================================================================= writes

  async start(user: AuthUser, dto: StartHandoverDto, scope: BranchScope = 'all') {
    const setup = await this.setupFor(user, dto, scope);
    const lines = checkCounts(setup.lines, dto.lines);
    const rules = await this.settings.getOperational(user.tenantId);
    const place: Place = { tenantId: user.tenantId, branchId: setup.branchId, stage: dto.stage, goods: setup.goods, driverEmail: setup.driverEmail };
    if (rules.countStagesApart) await this.assertNewHere(this.handovers.manager, user, place);
    const { id, picked, number } = await this.dataSource.transaction(async (manager) => {
      if (setup.sourceId && (await manager.exists(Handover, { where: { tenantId: user.tenantId, stage: dto.stage, sourceId: setup.sourceId, status: In(OPEN) } }))) {
        throw CustodyErrors.alreadyOpen();
      }
      const pick = await this.firstPick(manager, user, place, setup, rules);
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
          goods: setup.goods,
          ...(pick && { pickedId: pick, pickedAt: new Date(), picks: [{ userId: pick, at: new Date().toISOString() }] }),
        }),
      );
      await manager.save(manager.create(HandoverCount, { tenantId: user.tenantId, handoverId: h.id, round: 1, role: 'maker', userId: user.userId, lines }));
      return { id: h.id, picked: pick, number: h.number };
    });
    await this.record(user, 'handover.started', id, { number, stage: dto.stage, sourceId: setup.sourceId });
    if (picked) await this.askToCheck(user.tenantId, id, picked);
    return this.get(user, id);
  }

  /** The checker's blind count (round 1), or either person's recount in later rounds. */
  async count(user: AuthUser, id: string, given: CountLineDto[], role: 'maker' | 'checker', scope: BranchScope = 'all') {
    let mismatch: Error | null = null;
    let after: Handover | null = null;
    const rules = await this.settings.getOperational(user.tenantId);
    await this.dataSource.transaction(async (manager) => {
      const h = await this.find(manager, user.tenantId, id, scope, true);
      if (!OPEN.includes(h.status)) throw CustodyErrors.invalidStatus(h.number, h.status, 'counted');
      if (h.status === HandoverStatus.NEEDS_SUPERVISOR) throw CustodyErrors.notYourTurn('The counts differed too often. A supervisor counts now.');
      if (role === 'checker') {
        if (user.userId === h.makerId) throw CustodyErrors.samePerson();
        if (!h.checkerId && h.pickedId && h.pickedId !== user.userId) throw CustodyErrors.notYourTurn('Atlas picked somebody else for this count.');
        if (!h.checkerId && rules.countStagesApart) await this.assertNewHere(manager, user, await this.placeOf(manager, h));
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
        // To a supervisor only if there is one: nobody should be left waiting for a person who doesn't exist.
        const supervisor = rules.supervisorAfter > 0 && h.round >= rules.supervisorAfter && (await this.supervisorsFor(manager, h, rules)).length > 0;
        Object.assign(h, { status: supervisor ? HandoverStatus.NEEDS_SUPERVISOR : HandoverStatus.RECOUNT, round: h.round + 1, mismatchedLines: differ });
        await manager.save(h);
        mismatch = CustodyErrors.countsDiffer(h.number, differ, h.round, supervisor);
        after = h;
        return;
      }
      await this.confirmIn(manager, user, h, maker.lines, [maker, checker]);
      after = h;
    });
    const h = after as Handover | null;
    if (mismatch && h) {
      await this.record(user, 'handover.counts_differ', id, { number: h.number, lines: h.mismatchedLines, round: h.round - 1 });
      if (h.status === HandoverStatus.NEEDS_SUPERVISOR) {
        const who = await this.supervisorsFor(this.handovers.manager, h, rules);
        await this.notices.tell(h.tenantId, who, { title: `Counts differ: please count ${h.number}`, detail: `Two people counted different figures at ${await this.placeName(h)}. Your count decides.`, href: href(id), email: true });
      } else {
        await this.notices.tell(h.tenantId, [h.makerId, h.checkerId].filter((x) => x !== user.userId), { title: `Please count again: ${h.number}`, detail: `The two counts at ${await this.placeName(h)} don't match. Nothing has moved yet.`, href: href(id), email: true });
      }
      throw mismatch;
    }
    if (h) await this.notices.tell(h.tenantId, [h.makerId, h.checkerId].filter((x) => x !== user.userId), { title: `${h.number} went through`, detail: 'Both counts agree.', href: href(id) });
    return this.get(user, id);
  }

  /** A supervisor's own count, after the other two stayed different. It decides, and the owners see all the figures. */
  async settle(user: AuthUser, id: string, given: CountLineDto[], note: string, scope: BranchScope = 'all') {
    const rules = await this.settings.getOperational(user.tenantId);
    const h = await this.dataSource.transaction(async (manager) => {
      const h = await this.find(manager, user.tenantId, id, scope, true);
      if (h.status !== HandoverStatus.NEEDS_SUPERVISOR) throw CustodyErrors.invalidStatus(h.number, h.status, 'settled');
      if ([h.makerId, h.checkerId].includes(user.userId)) throw CustodyErrors.cantSettle('You counted these goods yourself. Somebody who took no part has to settle it.');
      if (rules.countStagesApart) await this.assertNewHere(manager, user, await this.placeOf(manager, h));
      const lines = checkCounts(h.lines, given);
      const counts = await manager.find(HandoverCount, { where: { tenantId: user.tenantId, handoverId: id }, order: { round: 'ASC', countedAt: 'ASC' } });
      await manager.save(manager.create(HandoverCount, { tenantId: user.tenantId, handoverId: id, round: h.round, role: 'supervisor', userId: user.userId, lines }));
      Object.assign(h, { supervisorId: user.userId, supervisorNote: note });
      // A reason for goods that didn't arrive may come from any of them; without one, the supervisor's words are it.
      await this.confirmIn(manager, user, h, lines.map((l) => ({ ...l, reason: l.reason ?? note.slice(0, 300) })), counts);
      return h;
    });
    const counts = await this.counts.find({ where: { tenantId: user.tenantId, handoverId: id } });
    const last = (role: Role) => counts.filter((c) => c.role === role).sort((a, b) => b.round - a.round)[0]?.lines ?? [];
    const products = await this.productNames(user.tenantId, h.lines);
    const figures = h.lines
      .filter((l) => qtyOf(last('maker'), l.key) !== qtyOf(last('checker'), l.key) || l.agreed !== qtyOf(last('maker'), l.key))
      .map((l) => `${(l.productId && products.get(l.productId)) || l.description || `line ${l.lineNumber}`}: ${qtyOf(last('maker'), l.key)} and ${qtyOf(last('checker'), l.key)} counted, settled at ${l.agreed}`);
    await this.notices.tell(h.tenantId, [h.makerId, h.checkerId], { title: `${h.number} is settled`, detail: note, href: href(id) });
    await this.notices.tell(h.tenantId, (await this.counters.owners(h.tenantId)).filter((x) => ![user.userId, h.makerId, h.checkerId].includes(x)), { title: `Counts differed at ${await this.placeName(h)}: ${h.number}`, detail: `${figures.join('. ')}.`, href: href(id), email: true });
    return this.get(user, id);
  }

  /** "I can't come": Atlas picks somebody else. Kept with the reason, so asking often shows. */
  async swap(user: AuthUser, id: string, reason: string, scope: BranchScope = 'all') {
    const next = await this.dataSource.transaction(async (manager) => {
      const h = await this.find(manager, user.tenantId, id, scope, true);
      if (h.status !== HandoverStatus.AWAITING_CHECK || !h.pickedId) throw CustodyErrors.swapTooLate();
      if (h.pickedId !== user.userId && !(await this.decides(user, h))) throw CustodyErrors.cantSwap();
      const next = (await this.pickNext(manager, h)) ?? (await this.pickNext(manager, h, true));
      if (!next) throw CustodyErrors.noChecker();
      this.setPick(h, next, { why: 'asked', note: reason, by: user.userId });
      await manager.save(h);
      await this.record(user, 'handover.swapped', id, { number: h.number, reason });
      return next;
    });
    await this.askToCheck(user.tenantId, id, next);
    return { swapped: true };
  }

  async cancel(user: AuthUser, id: string, reason: string | undefined, scope: BranchScope = 'all') {
    if (!reason) throw CustodyErrors.cancelReasonRequired();
    const h = await this.dataSource.transaction(async (manager) => {
      const h = await this.find(manager, user.tenantId, id, scope, true);
      if (!OPEN.includes(h.status)) throw CustodyErrors.invalidStatus(h.number, h.status, 'cancelled');
      const decides = await this.decides(user, h);
      if (!decides) {
        if (await this.locked(h)) throw CustodyErrors.supervisorOnly();
        await this.access.requireScope(user, 'handovers.make');
      }
      await manager.update(Handover, { id }, { status: HandoverStatus.CANCELLED, cancelledBy: user.userId, cancelReason: reason });
      return h;
    });
    await this.record(user, 'handover.cancelled', id, { number: h.number, reason });
    await this.notices.tell(h.tenantId, [h.makerId, h.checkerId ?? h.pickedId].filter((x) => x !== user.userId), { title: `${h.number} is cancelled`, detail: reason, href: href(id) });
    if (h.round > 1) await this.notices.tell(h.tenantId, (await this.counters.owners(h.tenantId)).filter((x) => ![user.userId, h.makerId, h.checkerId].includes(x)), { title: `Cancelled after the counts differed: ${h.number}`, detail: `At ${await this.placeName(h)}. ${reason}`, href: href(id), email: true });
    return this.get(user, id);
  }

  /** Every minute: whoever was picked and didn't come makes way for somebody else. When everyone was asked, the supervisors hear it, once. */
  async tick(only?: string): Promise<void> {
    const waiting: { id: string; tenantId: string }[] = await this.dataSource.query(
      `SELECT id, tenant_id AS "tenantId" FROM handovers WHERE status = 'awaiting_check' AND picked_id IS NOT NULL AND nobody_left_at IS NULL AND picked_at < now() - interval '5 minutes' AND ($1::uuid IS NULL OR tenant_id = $1) ORDER BY picked_at LIMIT 500`,
      [only ?? null],
    );
    const rulesOf = new Map<string, OperationalSettings | null>();
    for (const { id, tenantId } of waiting) {
      if (!rulesOf.has(tenantId)) rulesOf.set(tenantId, (await this.settings.isModuleEnabled(tenantId, 'stock_records')) ? await this.settings.getOperational(tenantId) : null);
      const rules = rulesOf.get(tenantId);
      if (!rules) continue;
      const done = await this.dataSource.transaction(async (manager) => {
        const h = await manager.findOne(Handover, { where: { id, tenantId }, lock: { mode: 'pessimistic_write' } });
        if (!h || h.status !== HandoverStatus.AWAITING_CHECK || !h.pickedId) return null;
        if (!rules.pickChecker) {
          // Switched off meanwhile: anyone who may check can do it.
          await manager.update(Handover, { id }, { pickedId: null, pickedAt: null });
          return null;
        }
        if (h.pickedAt!.getTime() > Date.now() - rules.repickMinutes * 60_000) return null;
        const next = await this.pickNext(manager, h);
        if (next) this.setPick(h, next, { why: 'late' });
        else h.nobodyLeftAt = new Date();
        await manager.save(h);
        return { h, next };
      });
      if (done?.next) await this.askToCheck(tenantId, id, done.next);
      else if (done) await this.notices.tell(tenantId, await this.supervisorsFor(this.handovers.manager, done.h, rules), { title: `Nobody has checked ${done.h.number}`, detail: `Everyone who can check at ${await this.placeName(done.h)} was asked.`, href: href(id), email: true });
    }
  }

  /** The owners hear it when counting is made less strict, except from whoever did it. */
  async rulesChanged(tenantId: string, by: string, rules: Record<string, { from: unknown; to: unknown }>) {
    const WORDS: Record<string, string> = { checkProduction: 'Two counts for production', checkTransferDispatch: 'Two counts for transfers leaving', checkTransferReceive: 'Two counts for transfers arriving', checkShipmentLoading: 'Two counts for loading shipments', countStagesApart: 'One person, one stage', pickChecker: 'Atlas picks who checks', supervisorAfter: 'A supervisor settles differences' };
    const off = Object.keys(rules).filter((k) => WORDS[k] && !rules[k].to).map((k) => WORDS[k]);
    if (!off.length) return;
    const who = (await this.names(tenantId, [by])).get(by) ?? 'Somebody from Atlas';
    await this.notices.tell(tenantId, (await this.counters.owners(tenantId)).filter((x) => x !== by), { title: 'Counting was made less strict', detail: `${who} switched off: ${off.join(', ')}.`, href: '/settings?tab=checks', email: true });
  }

  // ================================================================ helpers

  /** Agreed: run the real action as the maker, record what was agreed, link into the chain. */
  private async confirmIn(manager: EntityManager, user: AuthUser, h: Handover, final: CountLine[], counts: HandoverCount[]) {
    const makerUser: AuthUser = { tenantId: h.tenantId, userId: h.makerId, email: '' };
    const agreed = (key: string) => qtyOf(final, key)!;
    const reason = (key: string) => [...[...counts].reverse().map((c) => c.lines), final].map((x) => x.find((l) => l.key === key)?.reason).find(Boolean) || undefined;

    switch (h.stage) {
      case Stage.PRODUCTION: {
        const receipt = await this.production.createIn(manager, makerUser, { ...(h.payload as unknown as CreateProductionDto & { recipeId?: string | null }), quantity: agreed('main') });
        h.resultId = receipt.id;
        h.goods = [...new Set([...h.goods, receipt.id, ...(receipt.batchId ? [receipt.batchId] : [])])];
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
        // The batches that really went on the truck.
        h.goods = [...new Set([...h.goods, ...(await manager.find(ShipmentLine, { where: { tenantId: h.tenantId, shipmentId: h.sourceId! } })).flatMap((l) => batchesOf(l.batches))])];
        h.resultId = h.sourceId;
        break;
    }
    h.lines = h.lines.map((l) => ({ ...l, agreed: agreed(l.key) }));
    Object.assign(h, { status: HandoverStatus.CONFIRMED, confirmedAt: new Date(), mismatchedLines: [] });
    await manager.save(h);
    await this.chain.append(manager, h.tenantId, 'handover', h);
    await this.record(user, h.supervisorId ? 'handover.settled' : 'handover.confirmed', h.id, { number: h.number, ...(h.supervisorId && { note: h.supervisorNote }), stage: h.stage, round: h.round, makerId: h.makerId, checkerId: h.checkerId });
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
        const recipeId = await this.production.checkMaterials(user, { ...dto.production, quantity: counted }, scope);
        const { quantity: _q, ...rest } = dto.production;
        const payload = { ...rest, recipeId };
        return {
          sourceId: null,
          branchId: location.branchId,
          locationId: location.id,
          goods: await this.knownBatch(t, dto.production.productId, dto.production.batchNumber),
          driverEmail: null,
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
          goods: [...new Set([tr.id, ...(tr.shipmentId ? [tr.shipmentId] : []), ...lines.flatMap((l) => (l.batchId ? [l.batchId] : []))])],
          driverEmail: tr.shipmentId ? await this.driverEmail(this.handovers.manager, t, tr.shipmentId) : null,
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
          goods: await this.goodsOf(t, s),
          driverEmail: await this.driverEmail(this.handovers.manager, t, s.id),
          payload: null,
          lines: lines.map((l) => ({ key: l.id, lineNumber: l.lineNumber, productId: l.productId, description: l.description })),
        };
      }
    }
  }

  private rights(user: AuthUser) {
    return this.access.getAccess(user.tenantId, user.userId);
  }

  /** May this person settle, swap or cancel here? Never on a handover they counted themselves. */
  private async decides(user: AuthUser, h: Handover) {
    return ![h.makerId, h.checkerId].includes(user.userId) && covers((await this.rights(user)).get('handovers.decide'), h.branchId);
  }

  /** The counts differed and a supervisor settles such things here: the makers can't cancel it away. */
  private async locked(h: Handover) {
    return h.round > 1 && (await this.settings.getOperational(h.tenantId)).supervisorAfter > 0;
  }

  /** As what `user` can count now, if at all. `why` is set when only the "one person, one stage" rule stands in the way. */
  private async turn(user: AuthUser, h: Handover, counts: HandoverCount[]): Promise<{ role: Role | null; why: string | null }> {
    const no = { role: null, why: null };
    if (!OPEN.includes(h.status)) return no;
    const may = await this.rights(user);
    const has = (role: Role) => counts.some((c) => c.round === h.round && c.role === role);
    const right = (key: string) => covers(may.get(key), h.branchId);
    let role: Role;
    if (h.status === HandoverStatus.NEEDS_SUPERVISOR) {
      if (!(await this.decides(user, h))) return no;
      role = 'supervisor';
    } else if (user.userId === h.makerId) return !has('maker') && right('handovers.make') ? { role: 'maker', why: null } : no;
    else {
      if (has('checker') || !right('handovers.check')) return no;
      const only = h.checkerId ?? h.pickedId;
      if (only) return only === user.userId ? { role: 'checker', why: null } : no;
      role = 'checker';
    }
    if (!(await this.settings.getOperational(h.tenantId)).countStagesApart) return { role, why: null };
    const refused = await this.assertNewHere(this.handovers.manager, user, await this.placeOf(this.handovers.manager, h)).then(() => null, (e: { getResponse(): { message: string } }) => e.getResponse().message);
    return refused ? { role: null, why: refused } : { role, why: null };
  }

  /** "One person, one stage": refuses whoever counted these goods elsewhere, and the driver who takes them. */
  private async assertNewHere(m: EntityManager, user: AuthUser, place: Place) {
    const seen = (await this.counters.before(m, place)).get(user.userId);
    if (seen) throw CustodyErrors.countedBefore(seen.number, STAGE_WORDS[seen.stage]);
    if (this.counters.isDriver(place, user.email)) throw CustodyErrors.driverCantCount();
  }

  private async placeOf(m: EntityManager, h: Handover): Promise<Place> {
    const shipment = h.stage === Stage.SHIPMENT_LOADING ? h.sourceId : h.stage === Stage.PRODUCTION ? null : (await m.findOne(Transfer, { where: { tenantId: h.tenantId, id: h.sourceId! } }))?.shipmentId;
    return { tenantId: h.tenantId, branchId: h.branchId, stage: h.stage, goods: h.goods, driverEmail: shipment ? await this.driverEmail(m, h.tenantId, shipment) : null };
  }

  /** Who checks a new handover. Null: anyone who may. Throws when the rules leave nobody, before the count is saved. */
  private async firstPick(m: EntityManager, user: AuthUser, place: Place, setup: { sourceId: string | null; payload: Record<string, unknown> | null }, rules: OperationalSettings): Promise<string | null> {
    if (!rules.pickChecker && !rules.countStagesApart) return null;
    const people = await this.counters.eligible(m, place, 'handovers.check', [user.userId], rules.countStagesApart);
    if (!people.length) throw CustodyErrors.noChecker();
    if (!rules.pickChecker) return null;
    // Cancelled and started again: the same person checks, or cancelling would be a way to choose.
    const [before] = await m.query(
      `SELECT coalesce(checker_id, picked_id) AS id FROM handovers WHERE tenant_id = $1 AND stage::text = $2 AND status = 'cancelled' AND coalesce(checker_id, picked_id) IS NOT NULL
          AND CASE WHEN $3::uuid IS NULL THEN source_id IS NULL AND payload->>'productId' = $4 AND payload->>'locationId' = $5 AND created_at > now() - interval '1 day' ELSE source_id = $3 END
        ORDER BY created_at DESC LIMIT 1`,
      [place.tenantId, place.stage, setup.sourceId, setup.payload?.productId ?? null, setup.payload?.locationId ?? null],
    );
    return (people.find((p) => p.id === before?.id) ?? (await this.counters.pick(m, place.tenantId, user.userId, people)))!.id;
  }

  /** Somebody not asked yet; with `again`, anyone but the one who is picked now. */
  private async pickNext(m: EntityManager, h: Handover, again = false): Promise<string | null> {
    const { countStagesApart } = await this.settings.getOperational(h.tenantId);
    const people = await this.counters.eligible(m, await this.placeOf(m, h), 'handovers.check', [h.makerId, h.pickedId, ...(again ? [] : h.picks.map((p) => p.userId))], countStagesApart);
    return (await this.counters.pick(m, h.tenantId, h.makerId, people))?.id ?? null;
  }

  private setPick(h: Handover, userId: string, why: Omit<Pick, 'userId' | 'at'>) {
    Object.assign(h, { pickedId: userId, pickedAt: new Date(), nobodyLeftAt: null, picks: [...h.picks, { userId, at: new Date().toISOString(), ...why }] });
  }

  private async askToCheck(tenantId: string, id: string, userId: string) {
    const h = await this.handovers.findOneByOrFail({ id, tenantId });
    await this.notices.tell(tenantId, [userId], { title: `Please count: ${h.number}`, detail: `Atlas picked you to check ${STAGE_WORDS[h.stage]} at ${await this.placeName(h)}. Go and count the goods yourself.`, href: href(id), email: true });
  }

  private async supervisorsFor(m: EntityManager, h: Handover, rules: OperationalSettings): Promise<string[]> {
    return (await this.counters.eligible(m, await this.placeOf(m, h), 'handovers.decide', [h.makerId, h.checkerId], rules.countStagesApart)).map((p) => p.id);
  }

  private async placeName(h: Handover): Promise<string> {
    const [l] = await this.dataSource.query(`SELECT name FROM locations WHERE id = $1 AND tenant_id = $2`, [h.locationId, h.tenantId]);
    return l?.name ?? 'your branch';
  }

  private async names(tenantId: string, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (!wanted.length) return new Map();
    const rows: { id: string; name: string }[] = await this.dataSource.query(`SELECT id, full_name AS name FROM users WHERE tenant_id = $1 AND id = ANY($2::uuid[]) UNION ALL SELECT id, full_name FROM platform_admins WHERE id = ANY($2::uuid[])`, [tenantId, wanted]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async productNames(tenantId: string, lines: HandoverLine[]): Promise<Map<string, string>> {
    const rows: { id: string; name: string }[] = await this.dataSource.query(`SELECT id, name FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, lines.map((l) => l.productId).filter(Boolean)]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** The driver's own account, if they have one, is known by its email. */
  private async driverEmail(m: EntityManager, tenantId: string, shipmentId: string): Promise<string | null> {
    const [d] = await m.query(`SELECT d.email FROM shipments s JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id WHERE s.id = $1 AND s.tenant_id = $2`, [shipmentId, tenantId]);
    return d?.email ?? null;
  }

  private async knownBatch(tenantId: string, productId: string, batchNumber?: string): Promise<string[]> {
    if (!batchNumber) return [];
    return (await this.dataSource.query(`SELECT id FROM batches WHERE tenant_id = $1 AND product_id = $2 AND batch_number = $3`, [tenantId, productId, batchNumber])).map((b: { id: string }) => b.id);
  }

  /** The batches held for the order, or named on the transfer, that this shipment carries. */
  private async goodsOf(tenantId: string, s: Shipment): Promise<string[]> {
    const ids = [s.id, ...(s.transferId ? [s.transferId] : [])];
    if (s.transferId) ids.push(...(await this.dataSource.getRepository(TransferLine).find({ where: { tenantId, transferId: s.transferId } })).flatMap((l) => (l.batchId ? [l.batchId] : [])));
    if (s.orderId) ids.push(...(await this.dataSource.getRepository(OrderLine).find({ where: { tenantId, orderId: s.orderId } })).flatMap((l) => batchesOf(l.allocations)));
    return [...new Set(ids)];
  }

  /** The maker doesn't hear who Atlas picked until it is done. */
  private hidesChecker(user: AuthUser, h: Handover) {
    return user.userId === h.makerId && !!h.pickedId && h.status !== HandoverStatus.CONFIRMED;
  }

  /** The handover without anything that would give the count away. */
  private view(user: AuthUser, h: Handover) {
    const confirmed = h.status === HandoverStatus.CONFIRMED;
    const { picks: _picks, goods: _goods, ...rest } = h;
    // What was used gives away how much was made, so only the maker sees it before the counts agree.
    const { materials, ...payload } = h.payload ?? {};
    const hidden = this.hidesChecker(user, h);
    return {
      ...rest,
      payload: h.payload && { ...payload, ...((confirmed || h.makerId === user.userId) && materials ? { materials } : {}) },
      ...(hidden && { checkerId: null, pickedId: null }),
      /** Atlas picked who checks. */
      picked: !!h.pickedId,
      lines: h.lines.map((l) => (confirmed ? l : { key: l.key, lineNumber: l.lineNumber, productId: l.productId, description: l.description })),
    };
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

const batchesOf = (rows: { batchId: string | null }[] | null) => (rows ?? []).flatMap((b) => (b.batchId ? [b.batchId] : []));
