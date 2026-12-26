/**
 * DriverLinkService: the page a bus driver opens on their phone, without signing in. The token is the key; only its hash is kept.
 *   make       a new link closes the one before. Another driver closes it too (PassengersService.setCrew)
 *   open       the trip, who is on it (name, seat, paid: no phone numbers and no amounts) and what comes next
 *   position   only while the bus is on the way, and only after the driver agreed
 *   report     an SOS or a problem: whoever runs the trip hears it at once
 * Boarding, leaving and arriving are the office's own, with the same rules. The link works for a day after the bus arrived, for what is left to say.
 */
import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { agree, assertAgreed, toAgree } from '../consent/consent';
import type { PositionDto } from '../pod/dto/pod.dto';
import type { ReportDto } from '../road/road.dto';
import { RoadService } from '../road/road.service';
import { SettingsService } from '../settings/settings.service';
import { TrackingService } from '../tracking/tracking.service';
import { BusTrip } from './bus.entity';
import { BusErrors } from './passengers.errors';
import { PassengersService } from './passengers.service';

const AFTER_ARRIVAL = 24 * 3_600_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class DriverLinkService {
  constructor(
    private readonly db: DataSource,
    private readonly bus: PassengersService,
    private readonly settings: SettingsService,
    private readonly tracking: TrackingService,
    private readonly road: RoadService,
    private readonly audit: AuditService,
  ) {}

  /** The token is shown once. */
  async make(user: AuthUser, id: string, scope: BranchScope) {
    const t = await this.bus.get(user, id, scope);
    if (!t.driver) throw BusErrors.noDriver();
    if (scope !== 'all' && !scope.includes(t.branchId)) throw BusErrors.otherBranch();
    if (['arrived', 'cancelled'].includes(t.status)) throw BusErrors.tripClosed(t.number, t.status === 'arrived' ? 'has arrived already' : 'was cancelled');
    const token = randomBytes(32).toString('base64url');
    // Only if it is still the same driver: somebody may be choosing another one right now.
    const { affected } = await this.db.getRepository(BusTrip).update({ id, tenantId: user.tenantId, driverId: t.driver.id }, { driverLink: sha256(token), driverLinkId: randomUUID() });
    if (!affected) throw BusErrors.noDriver();
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'bus_trip.driver_link', entityType: 'bus_trip', entityId: id, details: { name: t.number, driver: t.driver.name } });
    return { token };
  }

  async open(token: string) {
    const trip = await this.find(token);
    const { tenantId, id } = trip;
    const [t, org] = await Promise.all([this.bus.forDriver(tenantId, id), this.settings.getOrganisation(tenantId)]);
    const open = ['scheduled', 'boarding'].includes(t.status);
    return {
      business: { name: org.tradingName, logoUrl: org.logoUrl ?? null, brandColor: org.brandColor ?? null, timezone: org.timezone },
      /** Whom to call, and the country for its emergency number. */
      office: { phone: org.contactPhone ?? null, country: org.country },
      trip: t,
      you: { startBoarding: t.status === 'scheduled' && !!t.vehicle, board: t.status === 'boarding', depart: t.status === 'boarding', arrive: t.status === 'departed', share: t.status === 'departed', report: open || t.status === 'departed' },
      consent: open || t.status === 'departed' ? await toAgree(this.db, { tenantId, linkId: trip.driverLinkId! }, 'bus_location') : null,
    };
  }

  async agree(token: string, version: number) {
    const t = await this.find(token);
    const [who] = await this.db.query('SELECT full_name AS name FROM drivers WHERE id = $1 AND tenant_id = $2', [t.driverId, t.tenantId]);
    await agree(this.db, { tenantId: t.tenantId, linkId: t.driverLinkId!, name: who?.name ?? 'The driver' }, 'bus_location', version);
    return { agreed: true };
  }

  async position(token: string, dto: PositionDto) {
    const t = await this.find(token);
    if (t.status !== 'departed') throw BusErrors.notOnTheWay();
    await assertAgreed(this.db, { tenantId: t.tenantId, linkId: t.driverLinkId! }, 'bus_location');
    await this.tracking.record(this.db.manager, t, dto, 'driver', false);
    return { saved: true, ask: null };
  }

  /** Needs no consent to share a position: whoever presses it sends this one place on purpose. */
  async report(token: string, dto: ReportDto) {
    const t = await this.find(token);
    if (['arrived', 'cancelled'].includes(t.status)) throw BusErrors.tripOver();
    const { vehicle, driver } = await this.bus.forDriver(t.tenantId, t.id);
    return this.road.reportBus({ ...t, plate: vehicle?.registration ?? null, driver }, dto);
  }

  async startBoarding(token: string) { return this.act(token, (t) => this.bus.startBoarding(t, t.id, 'all')); }
  async depart(token: string) { return this.act(token, (t) => this.bus.depart(t, t.id, 'all')); }
  async arrive(token: string) { return this.act(token, (t) => this.bus.arrive(t, t.id, 'all')); }
  async board(token: string, ticket: string, boarded: boolean) { return this.act(token, (t) => this.bus.board(t, t.id, ticket, boarded, 'all')); }

  private async act(token: string, fn: (t: { tenantId: string; userId: null; id: string }) => Promise<unknown>) {
    const { tenantId, id } = await this.find(token);
    await fn({ tenantId, userId: null, id });
    return this.open(token);
  }

  private async find(token: string): Promise<BusTrip> {
    const t = await this.db.getRepository(BusTrip).findOneBy({ driverLink: sha256(token ?? '') });
    if (!t || (t.arrivedAt && t.arrivedAt.getTime() < Date.now() - AFTER_ARRIVAL) || !(await this.settings.isModuleEnabled(t.tenantId, 'passengers'))) throw BusErrors.linkInvalid();
    return t;
  }
}
