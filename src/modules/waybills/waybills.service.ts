/**
 * Waybills (module `waybills`, Haulage): the paper that goes with a load, the checkpoints on its way, border papers, and two people who count what is
 * loaded and unloaded. Nobody sees what another person counted before two counts agree. The rules at the gate are in leaving.ts.
 */
import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { SequencesService } from '../../common/sequences/sequences';
import { AccessService, BranchScope } from '../access/access.service';
import { SettingsService } from '../settings/settings.service';
import { Shipment, ShipmentLine, ShipmentStatus as S } from '../shipments/shipment.entity';
import { isTruck } from '../trips/leave';
import { covers, TripsService } from '../trips/trips.service';
import { countsOf, makeWaybill, waybillOf } from './leaving';
import { Checkpoint, CountAt, LoadCount } from './waybill.entity';
import { CountDto, PassDto, PointsDto, WaybillDto } from './waybills.dto';
import { WaybillErrors } from './waybills.errors';

const BEFORE = [S.ASSIGNED, S.READY], ROAD = [S.DISPATCHED, S.IN_TRANSIT, S.DELIVERY_FAILED], CLOSED = [S.DELIVERED, S.RETURNED, S.CANCELLED];
/** This near to a checkpoint a load has reached it. Phones send every few seconds, so a truck can't slip through between two of them. */
const NEAR_KM = 3;
type By = string | null;

@Injectable()
export class WaybillsService {
  constructor(
    private readonly db: DataSource, private readonly trips: TripsService, private readonly access: AccessService, private readonly settings: SettingsService,
    private readonly sequences: SequencesService, private readonly audit: AuditService,
  ) {}

  // =================================================================== reads

  async view(user: AuthUser, id: string, scope: BranchScope) {
    const s = await this.trips.find(user.tenantId, id, scope);
    const [held, ops, w, points, counting] = await Promise.all([
      this.access.getAccess(s.tenantId, user.userId), this.settings.getOperational(s.tenantId), waybillOf(this.db.manager, s), this.points(s), this.counting(s, user.userId),
    ]);
    const may = (p: string) => covers(held.get(p), s.branchId), open = !CLOSED.includes(s.status), counts = ops.countTwice && isTruck(s);
    return {
      waybill: w && { number: w.number, at: w.createdAt, weightKg: w.weightKg, declaredValue: may('private.prices') ? w.declaredValue : null, note: w.note, crossesBorder: w.crossesBorder, papers: w.papers },
      borderPapers: ops.borderPapers, checkpoints: points, before: points.length || !open ? null : await this.lastTime(s), counting,
      you: {
        edit: open && may('shipments.manage'), pass: ROAD.includes(s.status) && may('shipments.dispatch'), value: may('private.prices'),
        count: counts && BEFORE.includes(s.status) && may('shipments.dispatch') ? 'loading' : counts && ROAD.includes(s.status) && may('shipments.deliver') ? 'unloading' : null,
      },
    };
  }

  /** The driver's part, on their link. */
  async forDriver(token: string) {
    const s = await this.ofLink(token);
    if (!s) return { paper: false, checkpoints: [], count: null };
    const ops = await this.settings.getOperational(s.tenantId), counts = ops.countTwice && isTruck(s);
    const at: CountAt | null = !counts ? null : BEFORE.includes(s.status) ? 'loading' : [S.DISPATCHED, S.IN_TRANSIT].includes(s.status) ? 'unloading' : null;
    const now = at && (await countsOf(this.db, s, at));
    return {
      /** The waybill says how many: not before they have counted. */
      paper: !!(await waybillOf(this.db.manager, s)) && !(at === 'loading' && !now!.agreed),
      checkpoints: ROAD.includes(s.status) ? (await this.points(s)).map(({ id, name, kind, passedAt, note }) => ({ id, name, kind, passedAt, note })) : [],
      count: at && now ? { at, state: now.agreed ? 'agreed' : now.people.length > 1 ? 'differ' : now.people.some((p) => !p.byUser) ? 'done' : 'open', lines: await this.items(s) } : null,
    };
  }

  /** Everything that is printed. */
  async paper(s: Shipment, value: boolean) {
    const [w, org, [x], lines] = await Promise.all([
      waybillOf(this.db.manager, s), this.settings.getOrganisation(s.tenantId),
      this.db.query(
        `SELECT c.name AS sender, coalesce(d.full_name, s.truck_driver) AS driver, coalesce(v.registration_number, s.truck_plate) AS plate, coalesce(v.type::text, s.truck_type) AS "vehicleType", o.name AS "from", o.address AS "fromPlace", t.name AS "to", t.address AS "toPlace"
           FROM shipments s LEFT JOIN orders r ON r.id = s.order_id AND r.tenant_id = s.tenant_id LEFT JOIN partners c ON c.id = coalesce(r.customer_partner_id, s.customer_partner_id) AND c.tenant_id = s.tenant_id
           LEFT JOIN drivers d ON d.id = s.driver_id AND d.tenant_id = s.tenant_id LEFT JOIN vehicles v ON v.id = s.vehicle_id AND v.tenant_id = s.tenant_id
           LEFT JOIN locations o ON o.id = s.origin_location_id AND o.tenant_id = s.tenant_id LEFT JOIN locations t ON t.id = s.destination_location_id AND t.tenant_id = s.tenant_id WHERE s.id = $1 AND s.tenant_id = $2`, [s.id, s.tenantId]),
      this.db.query(
        `SELECT l.id, coalesce(p.name, l.description, 'Item ' || l.line_number) AS name, p.unit_code AS unit, coalesce(l.quantity_loaded, l.quantity_planned)::float8 AS quantity FROM shipment_lines l
           LEFT JOIN products p ON p.id = l.product_id AND p.tenant_id = l.tenant_id WHERE l.shipment_id = $1 AND l.tenant_id = $2 ORDER BY l.line_number`, [s.id, s.tenantId]),
    ]);
    if (!w) throw WaybillErrors.noWaybill();
    // Loaded, but not left yet: what two people agreed on, not what was planned.
    const agreed = BEFORE.includes(s.status) && (await this.settings.getOperational(s.tenantId)).countTwice ? (await countsOf(this.db, s, 'loading')).agreed : null;
    const place = (name: string | null, a: unknown) => ({ name, address: a ?? null });
    return {
      number: w.number, shipment: s.number, at: s.dispatchedAt ?? w.createdAt, currency: org.currency, timezone: org.timezone,
      business: { name: org.tradingName, logoUrl: org.logoUrl, address: org.address, phone: org.contactPhone, email: org.contactEmail },
      from: s.pickupAddress ? place(null, s.pickupAddress) : place(x.from, x.fromPlace), to: s.destinationAddress ? place(null, s.destinationAddress) : place(x.to, x.toPlace),
      sender: x.sender, receiver: s.receiverName, driver: x.driver, plate: x.plate, vehicleType: x.vehicleType,
      lines: lines.map((l: { id: string; quantity: number }) => ({ ...l, quantity: agreed?.find((c) => c.lineId === l.id)?.quantity ?? l.quantity })), weightKg: w.weightKg, declaredValue: value ? w.declaredValue : null, note: w.note, papers: w.papers.map((p) => ({ name: p.name, number: p.number })),
    };
  }

  async officePaper(user: AuthUser, id: string, scope: BranchScope) {
    const s = await this.trips.find(user.tenantId, id, scope);
    return this.paper(s, covers((await this.access.getAccess(s.tenantId, user.userId)).get('private.prices'), s.branchId));
  }
  async driverPaper(token: string) {
    const s = await this.ofLink(token);
    if (!s || !(await this.forDriver(token)).paper) throw WaybillErrors.noWaybill();
    return this.paper(s, true);
  }

  /** The load of a driver's link; null where the business doesn't use this. */
  private async ofLink(token: string) {
    const s = await this.trips.ofLink(token);
    return (await this.settings.isModuleEnabled(s.tenantId, 'waybills')) ? s : null;
  }
  private async mustLink(token: string) {
    const s = await this.ofLink(token);
    if (!s) throw WaybillErrors.noWaybill();
    return s;
  }

  private points(s: Shipment): Promise<any[]> {
    return this.db.query(
      `SELECT c.id, c.name, c.kind, c.latitude::float8 AS latitude, c.longitude::float8 AS longitude, c.passed_at AS "passedAt", c.passed_how AS "passedHow", u.full_name AS "passedBy", c.note
         FROM checkpoints c LEFT JOIN users u ON u.id = c.passed_by AND u.tenant_id = c.tenant_id WHERE c.tenant_id = $1 AND c.shipment_id = $2 ORDER BY c.position`, [s.tenantId, s.id]);
  }

  private items(s: Shipment): Promise<{ lineId: string; name: string; unit: string | null; received: number | null }[]> {
    return this.db.query(`SELECT l.id AS "lineId", coalesce(p.name, l.description, 'Item ' || l.line_number) AS name, p.unit_code AS unit, l.quantity_delivered::float8 AS received FROM shipment_lines l LEFT JOIN products p ON p.id = l.product_id AND p.tenant_id = l.tenant_id WHERE l.tenant_id = $1 AND l.shipment_id = $2 ORDER BY l.line_number`, [s.tenantId, s.id]);
  }

  /** The way the last load to the same town took: mostly it is the same one again. */
  private async lastTime(s: Shipment) {
    const to = s.destinationAddress;
    if (!to?.city && !to?.state) return null;
    const [last] = await this.db.query(
      `SELECT s.id, s.number FROM shipments s WHERE s.tenant_id = $1 AND s.id <> $2 AND s.branch_id = $3 AND lower(coalesce(s.destination_address->>'city', '')) = lower($4) AND lower(coalesce(s.destination_address->>'state', '')) = lower($5)
          AND EXISTS (SELECT 1 FROM checkpoints c WHERE c.tenant_id = $1 AND c.shipment_id = s.id) ORDER BY s.created_at DESC LIMIT 1`, [s.tenantId, s.id, s.branchId, to.city ?? '', to.state ?? '']);
    return last ? { number: last.number, points: (await this.points(last.id ? ({ id: last.id, tenantId: s.tenantId } as Shipment) : s)).map(({ name, kind, latitude, longitude }) => ({ name, kind, latitude, longitude })) } : null;
  }

  /** How far the counting is. A number is only shown to who wrote it, until two agree; after the delivery everything is open. */
  private async counting(s: Shipment, me: string) {
    const [on, items, loading, unloading] = await Promise.all([this.settings.getOperational(s.tenantId), this.items(s), countsOf(this.db, s, 'loading'), countsOf(this.db, s, 'unloading')]);
    if ((!on.countTwice || !isTruck(s)) && !loading.people.length && !unloading.people.length) return null;
    const show = (c: typeof loading, open: boolean) => ({
      state: c.agreed ? 'agreed' : c.people.length > 1 ? 'differ' : c.people.length ? 'one' : 'none',
      people: c.people.map((p) => ({ name: p.name, driver: !p.byUser, mine: p.byUser === me, at: p.at, note: p.note, lines: open || c.agreed || p.byUser === me ? p.lines : null })),
    });
    return { items, loading: show(loading, false), unloading: show(unloading, s.status === S.DELIVERED) };
  }

  // ================================================================= changes

  async save(user: AuthUser, s: Shipment, dto: WaybillDto) {
    if (CLOSED.includes(s.status)) throw WaybillErrors.closed();
    const { borderPapers } = await this.settings.getOperational(s.tenantId);
    const number = await this.db.transaction(async (m) => {
      await this.trips.find(s.tenantId, s.id, 'all', m, true);
      const w = (await waybillOf(m, s)) ?? (await makeWaybill(m, s, this.sequences, user.userId));
      const starts = dto.crossesBorder && !w.crossesBorder && !dto.papers;
      const { papers, ...rest } = dto;
      Object.assign(w, Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)), { note: dto.note === undefined ? w.note : dto.note || null });
      if (papers) w.papers = papers.map((p) => ({ name: p.name, onBoard: p.onBoard, number: p.number || null }));
      else if (starts) w.papers = [...w.papers, ...borderPapers.filter((n) => !w.papers.some((p) => p.name.toLowerCase() === n.toLowerCase())).map((name) => ({ name, onBoard: false, number: null }))];
      await m.save(w);
      return w.number;
    });
    await this.record(s, user.userId, 'waybill.saved', { waybill: number });
  }

  async setPoints(user: AuthUser, s: Shipment, dto: PointsDto) {
    if (CLOSED.includes(s.status)) throw WaybillErrors.closed();
    await this.db.transaction(async (m) => {
      await this.trips.find(s.tenantId, s.id, 'all', m, true);
      const old = await m.findBy(Checkpoint, { tenantId: s.tenantId, shipmentId: s.id });
      const kept = new Set(dto.points.flatMap((p) => p.id ?? []));
      for (const id of kept) if (!old.some((o) => o.id === id)) throw WaybillErrors.pointNotFound();
      const gone = old.filter((o) => !kept.has(o.id)), stays = gone.find((o) => o.passedAt);
      if (stays) throw WaybillErrors.passedStays(stays.name);
      if (gone.length) await m.delete(Checkpoint, { id: In(gone.map((o) => o.id)), tenantId: s.tenantId });
      await m.save(dto.points.map(({ id, ...p }, position) => {
        const was = old.find((o) => o.id === id);
        // A place that was passed is no longer renamed or moved: it says where the load was.
        return m.create(Checkpoint, was?.passedAt ? { ...was, position } : { ...(was ?? { tenantId: s.tenantId, shipmentId: s.id }), ...p, latitude: p.latitude ?? null, longitude: p.longitude ?? null, position });
      }));
    });
    await this.record(s, user.userId, 'waybill.checkpoints', { count: dto.points.length });
  }

  async pass(s: Shipment, pointId: string, dto: PassDto, by: By) {
    if (!ROAD.includes(s.status)) throw WaybillErrors.notOnRoad();
    const point = await this.db.getRepository(Checkpoint).findOneBy({ id: pointId, tenantId: s.tenantId, shipmentId: s.id });
    if (!point) throw WaybillErrors.pointNotFound();
    const passed = dto.passed !== false;
    Object.assign(point, passed ? { passedAt: point.passedAt ?? new Date(), passedHow: point.passedHow ?? (by ? 'office' : 'driver'), passedBy: point.passedAt ? point.passedBy : by } : { passedAt: null, passedHow: null, passedBy: null }, dto.note !== undefined && { note: dto.note || null });
    await this.db.getRepository(Checkpoint).save(point);
    await this.record(s, by, passed ? 'waybill.passed' : 'waybill.not_passed', { place: point.name });
  }

  async count(s: Shipment, dto: CountDto, by: By) {
    if (!(await this.settings.getOperational(s.tenantId)).countTwice || !isTruck(s)) throw WaybillErrors.countOff();
    await this.db.transaction(async (m) => {
      const now = await this.trips.find(s.tenantId, s.id, 'all', m, true);
      if (!(dto.at === 'loading' ? BEFORE : [S.DISPATCHED, S.IN_TRANSIT]).includes(now.status)) throw WaybillErrors.notNow();
      const lines = await m.findBy(ShipmentLine, { tenantId: s.tenantId, shipmentId: s.id });
      if (dto.lines.length !== lines.length || !lines.every((l) => dto.lines.some((x) => x.lineId === l.id))) throw WaybillErrors.countAll();
      // Two people agreed: a third number would only unsettle it.
      if (dto.at === 'loading' && (await countsOf(m, s, 'loading')).agreed) throw WaybillErrors.notNow();
      await m.save(m.create(LoadCount, { tenantId: s.tenantId, shipmentId: s.id, at: dto.at, lines: dto.lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity })), byUser: by, note: dto.note || null }));
    });
    await this.record(s, by, dto.at === 'loading' ? 'waybill.counted_loading' : 'waybill.counted_unloading');
  }

  passByLink = async (token: string, pointId: string, dto: PassDto) => { await this.pass(await this.mustLink(token), pointId, dto, null); return this.forDriver(token); };
  countByLink = async (token: string, dto: CountDto) => { await this.count(await this.mustLink(token), dto, null); return this.forDriver(token); };

  // =============================================================== by itself

  /** Ticks the checkpoints that loads on the road have reached. */
  async watch(): Promise<number> {
    const [, n] = await this.db.query(
      `UPDATE checkpoints c SET passed_at = p.seen_at, passed_how = 'phone', updated_at = now() FROM shipments s, vehicle_positions p, tenant_modules t
        WHERE c.passed_at IS NULL AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL AND s.id = c.shipment_id AND s.tenant_id = c.tenant_id AND s.status IN ('dispatched','in_transit')
          AND p.shipment_id = s.id AND p.tenant_id = s.tenant_id AND p.seen_at >= s.dispatched_at AND p.seen_at > now() - interval '10 minutes'
          AND t.tenant_id = s.tenant_id AND t.module_key = 'waybills' AND t.enabled
          AND 12742 * asin(sqrt(power(sin(radians(p.latitude::float8 - c.latitude::float8) / 2), 2) + cos(radians(p.latitude::float8)) * cos(radians(c.latitude::float8)) * power(sin(radians(p.longitude::float8 - c.longitude::float8) / 2), 2))) <= ${NEAR_KM}`);
    return n;
  }

  private record(s: Shipment, by: By, action: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: s.tenantId, actorUserId: by, action, entityType: 'shipment', entityId: s.id, details });
  }
}
