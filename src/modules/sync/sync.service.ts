/**
 * SyncService (F25): applies actions a device queued while offline.
 *
 *   - In the order sent. Each action on its own: one rejection doesn't stop the rest.
 *   - At most once: the key is claimed in sync_actions first; a repeat gets the stored outcome.
 *   - Checked now, not when it happened: module on, permission, branch scope, status and stock
 *     rules all go through the same service method (and gate) as the online route.
 *   - Never half-applied: each service method runs in its own transaction; a rejection stores
 *     the reason for the device's "Needs attention" list.
 *   - A server fault (not a rule) releases the key so the device can simply retry.
 */
import { BadRequestException, ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { AdjustmentsService } from '../inventory/adjustments.service';
import { CreateAdjustmentDto, CreateReceiptDto } from '../inventory/dto/inventory.dto';
import { ReceiptsService } from '../inventory/receipts.service';
import { ConfirmLoadingDto, ReceiveDto } from '../pod/dto/pod.dto';
import { PodService } from '../pod/pod.service';
import { SettingsErrors } from '../settings/settings.errors';
import { SettingsService } from '../settings/settings.service';
import { findModule } from '../settings/catalog';
import { DeliverShipmentDto, FailShipmentDto, NoteDto } from '../shipments/dto/shipment.dto';
import { ShipmentsService } from '../shipments/shipments.service';
import { DispatchTransferDto, ReceiveTransferDto } from '../transfers/dto/transfer.dto';
import { TransfersService } from '../transfers/transfers.service';
import { LINK_ACTIONS, SyncActionDto } from './dto/sync.dto';
import { SyncAction, SyncStatus } from './sync-action.entity';

type Ctx = { user: AuthUser; id: string; body: any; scope: BranchScope; happenedAt: Date };

interface Handler {
  module: string;
  permission: string;
  dto: new () => object;
  /** Acts on an existing record (payload.id). */
  needsId: boolean;
  run: (c: Ctx) => Promise<any>;
}

export interface SyncOutcome {
  key: string;
  type: string;
  status: 'applied' | 'rejected' | 'duplicate' | 'in_progress' | 'error';
  /** For duplicate: what happened the first time. */
  firstOutcome?: 'applied' | 'rejected' | 'dismissed';
  result?: Record<string, unknown> | null;
  error?: Record<string, unknown> | null;
}

/** A rejected action as the office sees it. */
export interface OfficeAction {
  key: string;
  type: string;
  /** Me, or the kind of delivery link it came through. */
  sentBy: string;
  happenedAt: Date;
  receivedAt: Date;
  reason: string;
  record: { id: string; number: string } | null;
  location: string | null;
  receiverName: string | null;
  note: string | null;
  lines: { product: string | null; unit: string | null; quantity: number | null; reason: string | null }[];
}
interface WaitingRow {
  id: string;
  key: string;
  type: string;
  payload: Record<string, unknown> | null;
  error: Record<string, unknown> | null;
  happenedAt: Date;
  receivedAt: Date;
  linkRole: string | null;
  shipmentId: string | null;
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Where the record of an action lives, by the first part of its type. */
const RECORD_TABLES: Record<string, string> = { shipment: 'shipments', delivery_link: 'shipments', transfer: 'transfers', goods_receipt: 'goods_receipts' };

class NoBody {}

const SyncErrors = {
  idRequired: () => new BadRequestException({ code: 'PAYLOAD_ID_REQUIRED', message: 'payload.id (the record this action is for) is required.' }),
  invalid: (message: string) => new BadRequestException({ code: 'INVALID_PAYLOAD', message }),
  wrongSender: () => new ForbiddenException({ code: 'WRONG_ACTION_FOR_SENDER', message: 'Delivery link actions go to POST /d/:token/sync; staff actions to POST /sync.' }),
};

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private readonly handlers: Record<string, Handler>;

  constructor(
    @InjectRepository(SyncAction) private readonly actions: Repository<SyncAction>,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly receipts: ReceiptsService,
    private readonly adjustments: AdjustmentsService,
    private readonly transfers: TransfersService,
    private readonly shipments: ShipmentsService,
    private readonly pod: PodService,
    private readonly audit: AuditService,
  ) {
    this.handlers = {
      'goods_receipt.create': {
        module: 'stock_records', permission: 'inventory.receive', dto: CreateReceiptDto, needsId: false,
        // Offline, "received today" means the day it happened, not the day it synced.
        run: async (c) => {
          const tz = (await this.settings.getOrganisation(c.user.tenantId)).timezone;
          return this.receipts.create(c.user, { ...c.body, receivedAt: c.body.receivedAt ?? dayOf(c.happenedAt, tz) }, c.scope);
        },
      },
      'goods_receipt.post': { module: 'stock_records', permission: 'inventory.receive', dto: NoBody, needsId: true, run: (c) => this.receipts.post(c.user, c.id, c.scope) },
      'stock_adjustment.create': { module: 'stock_records', permission: 'inventory.adjust', dto: CreateAdjustmentDto, needsId: false,
        run: async (c) => {
          await this.settings.assertMayAdjustAlone(c.user.tenantId, c.body.type);
          return this.adjustments.create(c.user, c.body, c.scope);
        },
      },
      'transfer.dispatch': {
        module: 'transfers', permission: 'transfers.dispatch', dto: DispatchTransferDto, needsId: true,
        run: async (c) => {
          await this.settings.assertNoCheckRequired(c.user.tenantId, 'checkTransferDispatch');
          return this.transfers.dispatch(c.user, c.id, c.body, c.scope);
        },
      },
      'transfer.receive': {
        module: 'transfers', permission: 'transfers.receive', dto: ReceiveTransferDto, needsId: true,
        run: async (c) => {
          await this.settings.assertNoCheckRequired(c.user.tenantId, 'checkTransferReceive');
          const view = await this.access.requireScope(c.user, 'transfers.view').catch(() => c.scope);
          return this.transfers.receive(c.user, c.id, c.body, c.scope, view);
        },
      },
      'shipment.ready': { module: 'shipments', permission: 'shipments.dispatch', dto: NoteDto, needsId: true, run: (c) => this.shipments.ready(c.user, c.id, c.body.note, c.scope) },
      'shipment.in_transit': { module: 'shipments', permission: 'shipments.dispatch', dto: NoteDto, needsId: true, run: (c) => this.shipments.inTransit(c.user, c.id, c.body.note, c.scope) },
      'shipment.fail': { module: 'shipments', permission: 'shipments.deliver', dto: FailShipmentDto, needsId: true, run: (c) => this.shipments.fail(c.user, c.id, c.body.reasonId, c.body.note, c.scope) },
      'shipment.deliver': { module: 'shipments', permission: 'shipments.deliver', dto: DeliverShipmentDto, needsId: true, run: (c) => this.shipments.deliver(c.user, c.id, c.body, c.scope) },
    };
  }

  /** Staff actions, from a signed-in device. */
  async syncUser(user: AuthUser, deviceId: string | undefined, actions: SyncActionDto[]) {
    const results: SyncOutcome[] = [];
    for (const a of actions) {
      results.push(
        await this.one(user.tenantId, { userId: user.userId, linkId: null, deviceId }, a, async () => {
          if ((LINK_ACTIONS as readonly string[]).includes(a.type)) throw SyncErrors.wrongSender();
          const h = this.handlers[a.type];
          if (!(await this.settings.isModuleEnabled(user.tenantId, h.module))) throw SettingsErrors.moduleDisabled(findModule(h.module)?.name ?? h.module);
          const scope = await this.access.requireScope(user, h.permission);
          const { id, ...rest } = a.payload as { id?: unknown };
          if (h.needsId && (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) throw SyncErrors.idRequired();
          const body = await checked(h.dto, rest);
          return h.run({ user, id: id as string, body, scope, happenedAt: new Date(a.happenedAt) });
        }),
      );
    }
    return summary(results);
  }

  /** Driver / receiver link actions (no sign-in; the token is the permission). */
  async syncLink(token: string, deviceId: string | undefined, actions: SyncActionDto[]) {
    const link = await this.pod.linkForSync(token);
    const results: SyncOutcome[] = [];
    for (const a of actions) {
      results.push(
        await this.one(link.tenantId, { userId: null, linkId: link.id, deviceId }, a, async () => {
          if (!(LINK_ACTIONS as readonly string[]).includes(a.type)) throw SyncErrors.wrongSender();
          if (a.type === 'delivery_link.receive') return this.pod.receive(token, await checked(ReceiveDto, a.payload));
          return this.pod.confirmLoading(token, await checked(ConfirmLoadingDto, a.payload));
        }),
      );
    }
    return summary(results);
  }

  /** Rejected actions waiting for the user (the "Needs attention" list). */
  attention(who: { tenantId: string; userId?: string; linkId?: string }) {
    return this.actions.find({
      where: { tenantId: who.tenantId, status: SyncStatus.REJECTED, ...(who.userId ? { userId: who.userId } : { linkId: who.linkId }) },
      order: { receivedAt: 'ASC' },
    });
  }

  async attentionForLink(token: string) {
    const link = await this.pod.linkForSync(token);
    return this.attention({ tenantId: link.tenantId, linkId: link.id });
  }

  /**
   * For the office screen: my own rejected actions, plus those sent through delivery links of shipments
   * I manage (a driver has no account, so nobody else would see them). Names instead of ids; codes and
   * signatures are left out.
   */
  async officeAttention(user: AuthUser): Promise<OfficeAction[]> {
    const rows = await this.waiting(user);
    const t = user.tenantId;
    const db = this.actions.manager;
    const linesOf = (r: WaitingRow): Record<string, unknown>[] => (Array.isArray(r.payload?.lines) ? r.payload.lines.filter((l) => l && typeof l === 'object') : []);
    /** id -> name, for the ids that really are ids. */
    const names = async (sql: string, ids: unknown[]) => {
      const real = [...new Set(ids.filter((id): id is string => typeof id === 'string' && UUID.test(id)))];
      const found: { id: string; name: string; unit?: string }[] = real.length ? await db.query(sql, [t, real]) : [];
      return new Map(found.map((x) => [x.id, x]));
    };
    const about = (r: WaitingRow) => RECORD_TABLES[r.type.split('.')[0]];
    const recordId = (r: WaitingRow) => r.shipmentId ?? r.payload?.id;
    const allLines = rows.flatMap(linesOf);
    const lineIds = allLines.map((l) => l.lineId);
    const fromLines = (table: string) => `SELECT l.id, p.name, p.unit_code AS unit FROM ${table} l JOIN products p ON p.id = l.product_id AND p.tenant_id = l.tenant_id WHERE l.tenant_id = $1 AND l.id = ANY($2::uuid[])`;
    const [products, shipmentLines, transferLines, places, ...records] = await Promise.all([
      names('SELECT id, name, unit_code AS unit FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])', allLines.map((l) => l.productId)),
      names(`SELECT l.id, coalesce(p.name, l.description) AS name, p.unit_code AS unit FROM shipment_lines l LEFT JOIN products p ON p.id = l.product_id AND p.tenant_id = l.tenant_id WHERE l.tenant_id = $1 AND l.id = ANY($2::uuid[])`, lineIds),
      names(fromLines('transfer_lines'), lineIds),
      names('SELECT id, name FROM locations WHERE tenant_id = $1 AND id = ANY($2::uuid[])', rows.map((r) => r.payload?.locationId)),
      ...['shipments', 'transfers', 'goods_receipts'].map((table) =>
        names(`SELECT id, number AS name FROM ${table} WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, rows.filter((r) => about(r) === table).map(recordId)),
      ),
    ]);
    const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const number = (v: unknown) => (typeof v === 'number' ? v : null);

    return rows.map((r) => {
      const record = records.map((m) => m.get(recordId(r) as string)).find(Boolean);
      return {
        key: r.key,
        type: r.type,
        sentBy: r.linkRole ?? 'me',
        happenedAt: r.happenedAt,
        receivedAt: r.receivedAt,
        reason: text(r.error?.message) ?? 'It was refused.',
        record: record ? { id: record.id, number: record.name } : null,
        location: places.get(r.payload?.locationId as string)?.name ?? null,
        receiverName: text(r.payload?.receiverName),
        note: text(r.payload?.note),
        lines: linesOf(r).map((l) => {
          const product = products.get(l.productId as string) ?? shipmentLines.get(l.lineId as string) ?? transferLines.get(l.lineId as string);
          return { product: product?.name ?? null, unit: product?.unit ?? null, quantity: number(l.quantity) ?? number(l.countedQuantity), reason: text(l.reason) ?? text(l.shortfallReason) };
        }),
      };
    });
  }

  /** Oldest first, 200 at most. With a key, only that one. */
  private async waiting(user: AuthUser, key?: string): Promise<WaitingRow[]> {
    const manages = (await this.settings.isModuleEnabled(user.tenantId, 'shipments')) ? (await this.access.getAccess(user.tenantId, user.userId)).get('shipments.deliver') : undefined;
    const params: unknown[] = [user.tenantId, user.userId];
    const param = (v: unknown) => `$${params.push(v)}`;
    const links = !manages ? '' : manages === 'all' ? 'OR s.id IS NOT NULL' : `OR s.branch_id = ANY(${param(manages)}::uuid[])`;
    return this.actions.manager.query(
      `SELECT a.id, a.key, a.type, a.payload, a.error, a.happened_at AS "happenedAt", a.received_at AS "receivedAt", k.role AS "linkRole", s.id AS "shipmentId"
         FROM sync_actions a
         LEFT JOIN delivery_links k ON k.id = a.link_id AND k.tenant_id = a.tenant_id
         LEFT JOIN shipments s ON s.id = k.shipment_id AND s.tenant_id = a.tenant_id
        WHERE a.tenant_id = $1 AND a.status = 'rejected' AND (a.user_id = $2 ${links}) ${key === undefined ? '' : `AND a.key = ${param(key)}`}
        ORDER BY a.received_at LIMIT 200`,
      params,
    );
  }

  /** The user has redone or given up on a rejected action: their own, or one from a link of a shipment they manage. */
  async dismiss(user: AuthUser, key: string) {
    const [row] = await this.waiting(user, key);
    if (!row) throw new BadRequestException({ code: 'NOTHING_TO_DISMISS', message: 'No rejected update with that key is waiting for you.' });
    await this.actions.update({ id: row.id }, { status: SyncStatus.DISMISSED });
    await this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action: 'sync_action.dismissed', entityType: 'sync_action', entityId: row.id, details: { key, type: row.type } });
    return { key, status: SyncStatus.DISMISSED };
  }

  // ================================================================ helpers

  private async one(tenantId: string, who: { userId: string | null; linkId: string | null; deviceId?: string }, a: SyncActionDto, apply: () => Promise<any>): Promise<SyncOutcome> {
    // Claim the key. If it is already there, this is a retry: answer from what is stored.
    const claimed = await this.actions
      .createQueryBuilder()
      .insert()
      .values({ tenantId, key: a.key, userId: who.userId, linkId: who.linkId, deviceId: who.deviceId ?? null, type: a.type, payload: a.payload as any, happenedAt: new Date(a.happenedAt) })
      .orIgnore()
      .returning(['id'])
      .execute();
    const id: string | undefined = claimed.raw[0]?.id;
    if (!id) {
      const prev = await this.actions.findOneByOrFail({ tenantId, key: a.key });
      const sameSender = prev.userId === who.userId && prev.linkId === who.linkId;
      if (!sameSender) return { key: a.key, type: a.type, status: 'rejected', error: { code: 'KEY_ALREADY_USED', message: 'This key was used by someone else. Make a new key.' } };
      if (prev.status === SyncStatus.PROCESSING) return { key: a.key, type: a.type, status: 'in_progress' };
      return { key: a.key, type: a.type, status: 'duplicate', firstOutcome: prev.status as SyncOutcome['firstOutcome'], result: prev.result, error: prev.error };
    }

    try {
      const record = await apply();
      const result = summarise(a.type, record);
      await this.actions.update({ id }, { status: SyncStatus.APPLIED, result: result as any, appliedAt: new Date() });
      return { key: a.key, type: a.type, status: 'applied', result };
    } catch (e) {
      if (e instanceof HttpException && e.getStatus() < 500) {
        const body = e.getResponse();
        const error = typeof body === 'object' ? (body as Record<string, unknown>) : { message: body };
        delete error.statusCode;
        await this.actions.update({ id }, { status: SyncStatus.REJECTED, error: error as any });
        return { key: a.key, type: a.type, status: 'rejected', error };
      }
      // Not a rule but a fault: let the device retry the same key later.
      this.logger.error(`Sync ${a.type} ${a.key} failed: ${(e as Error).message}`);
      await this.actions.delete({ id });
      return { key: a.key, type: a.type, status: 'error', error: { code: 'TRY_AGAIN', message: 'Something went wrong on our side. It will be retried.' } };
    }
  }
}

/** Runs the online route's DTO rules on the payload (same as the ValidationPipe would). */
async function checked<T extends object>(cls: new () => T, body: unknown): Promise<T> {
  // Actions that only need the record id take no body: anything else sent is refused.
  if ((cls as unknown) === NoBody) {
    const extra = Object.keys((body as object) ?? {});
    if (extra.length) throw SyncErrors.invalid(`property ${extra[0]} should not exist`);
    return {} as T;
  }
  const obj = plainToInstance(cls, body ?? {});
  const errors = await validate(obj, { whitelist: true, forbidNonWhitelisted: true });
  if (errors.length) {
    const first = (e: (typeof errors)[number]): string => (e.constraints ? Object.values(e.constraints)[0] : e.children?.length ? first(e.children[0]) : `${e.property} is invalid`);
    throw SyncErrors.invalid(first(errors[0]));
  }
  return obj;
}

/** Enough to update the device: what kind of record, its id, number and status. */
function summarise(type: string, r: any): Record<string, unknown> {
  if (!r || typeof r !== 'object') return { done: true };
  const pick = (o: any) => Object.fromEntries(['id', 'number', 'status'].filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
  return { record: type.split('.')[0], ...pick(r.shipment ?? r) };
}

function summary(results: SyncOutcome[]) {
  const count = (s: string) => results.filter((r) => r.status === s).length;
  return { applied: count('applied'), rejected: count('rejected'), duplicate: count('duplicate'), retryLater: count('error') + count('in_progress'), results };
}

/** The calendar day it happened, in the business's own timezone. */
function dayOf(d: Date, timeZone = 'Africa/Lagos') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
