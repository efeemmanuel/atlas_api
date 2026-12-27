/**
 * EmployeesService: the people who work in a business.
 * Employees are the `users` from Module 1; this adds inviting, adding,
 * editing, deactivating and reactivating them.
 *
 * Rules:
 *  - Everything is filtered by the caller's business (tenantId).
 *  - Who may view or change employees is checked on the routes (@RequirePermission).
 *  - An email can only belong to one Atlas account, and have one pending invite per business.
 *  - Invite links last 7 days and work once.
 *  - Deactivating signs the person out at once; their history stays.
 *  - You can't deactivate yourself, the owner, or the last active Administrator.
 *  - Roles and branches on an invitation are applied when it is accepted. Naming a role needs the
 *    same permission as giving one (roles.manage), so nobody can invite someone above themselves.
 *  - Inviting and resending say whether the email really went out (`emailSent`).
 *  - Every change goes to the audit log.
 */
import { statusCounts } from '../../common/summary/status-counts';
import { MessagingService } from '../integrations/senders.service';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'crypto';
import { DataSource, FindOptionsWhere, ILike, LessThan, MoreThan, QueryFailedError, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { AuthService } from '../auth/auth.service';
import { Tenant } from '../auth/entities/tenant.entity';
import { User, UserStatus } from '../auth/entities/user.entity';
import { SettingsService } from '../settings/settings.service';
import {
  AcceptInvitationDto,
  CreateEmployeeDto,
  InviteEmployeeDto,
  ListEmployeesQuery,
  ListInvitationsQuery,
  UpdateEmployeeDto,
} from './dto/employee.dto';
import { EmployeeErrors } from './employees.errors';
import { Invitation, InvitationAccess, InvitationStatus } from './entities/invitation.entity';
import { mail } from '../templates/mail';

export const INVITE_DAYS = 7;
const PG_UNIQUE_VIOLATION = '23505';

@Injectable()
export class EmployeesService {
  private readonly logger = new Logger(EmployeesService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Invitation) private readonly invitations: Repository<Invitation>,
    @InjectRepository(Tenant) private readonly tenants: Repository<Tenant>,
    private readonly dataSource: DataSource,
    private readonly auth: AuthService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly access: AccessService,
    private readonly messaging: MessagingService,
  ) {}

  // =============================================================== employees

  /** Counts by status, plus invitations still waiting, for the cards and chips. */
  async summary(tenantId: string) {
    const counts = await statusCounts(this.users, tenantId);
    const invited = await this.invitations.createQueryBuilder('i').where('i.tenant_id = :tenantId', { tenantId }).andWhere('i.accepted_at IS NULL').andWhere('i.revoked_at IS NULL').andWhere('i.expires_at > now()').getCount();
    return { ...counts, invited };
  }

  async list(tenantId: string, query: ListEmployeesQuery, hidden: string[] = []) {
    const base: FindOptionsWhere<User> = { tenantId, ...(query.status && { status: query.status }) };
    const term = query.search && ILike(`%${escapeLike(query.search)}%`);
    const [data, total] = await this.users.findAndCount({
      where: term ? [{ ...base, fullName: term }, ...(hidden.includes('staff') ? [] : [{ ...base, email: term }])] : base,
      order: query.sort === 'newest' ? { createdAt: 'DESC' } : query.sort === 'last_login' ? { lastLoginAt: { direction: 'DESC', nulls: 'LAST' } } : { fullName: 'ASC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data, total, page: query.page, limit: query.limit };
  }

  async get(tenantId: string, id: string): Promise<User> {
    const employee = await this.users.findOne({ where: { id, tenantId } });
    if (!employee) throw EmployeeErrors.notFound();
    return employee;
  }

  /** Finds an employee of this business by email (used by bulk actions). */
  findByEmail(tenantId: string, email: string): Promise<User | null> {
    return this.users.findOne({ where: { tenantId, email: email.toLowerCase() } });
  }

  /**
   * Adds an employee straight away with a temporary password. They must set
   * their own password at first sign-in. The temporary password is returned
   * once, so the owner can pass it on; it is never stored in plain text.
   */
  async create(user: AuthUser, dto: CreateEmployeeDto) {
    await this.assertEmailFree(dto.email);
    await this.settings.assertRoom(user.tenantId, 'users');

    const temporaryPassword = dto.temporaryPassword ?? generateTemporaryPassword();
    const employee = this.users.create({
      tenantId: user.tenantId,
      email: dto.email,
      fullName: dto.fullName,
      phone: dto.phone ? await this.phone(user.tenantId, dto.phone) : null,
      passwordHash: await this.auth.hashPassword(temporaryPassword),
      mustChangePassword: true,
    });
    const saved = await this.saveUserCatchingDuplicate(employee);
    await this.record(user, 'employee.created', 'user', saved.id, { email: saved.email });
    return { employee: saved, temporaryPassword };
  }

  async update(user: AuthUser, id: string, dto: UpdateEmployeeDto): Promise<User> {
    const employee = await this.get(user.tenantId, id);

    if (dto.fullName !== undefined) employee.fullName = dto.fullName;
    if (dto.phone !== undefined) employee.phone = await this.phone(user.tenantId, dto.phone);

    await this.users.update({ id, tenantId: user.tenantId }, { fullName: employee.fullName, phone: employee.phone });
    await this.record(user, 'employee.updated', 'user', id, {
      fields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined),
    });
    return employee;
  }

  /** Blocks sign-in and signs them out everywhere at once. Their records stay. */
  async deactivate(user: AuthUser, id: string): Promise<User> {
    if (id === user.userId) throw EmployeeErrors.cannotDeactivateSelf();
    const employee = await this.get(user.tenantId, id);
    if (employee.isOwner) throw EmployeeErrors.ownerProtected();
    if (await this.access.isLastActiveAdmin(user.tenantId, id)) throw EmployeeErrors.lastAdmin();
    if (employee.status === UserStatus.DEACTIVATED) throw EmployeeErrors.alreadyDeactivated(employee.fullName);

    Object.assign(employee, { status: UserStatus.DEACTIVATED, deactivatedAt: new Date() });
    await this.users.update({ id, tenantId: user.tenantId }, { status: employee.status, deactivatedAt: employee.deactivatedAt });
    await this.auth.revokeAllRefreshTokens(id); // the JWT check also refuses deactivated users right away
    await this.record(user, 'employee.deactivated', 'user', id);
    return employee;
  }

  async reactivate(user: AuthUser, id: string): Promise<User> {
    const employee = await this.get(user.tenantId, id);
    if (employee.status !== UserStatus.DEACTIVATED) throw EmployeeErrors.alreadyActive(employee.fullName);
    await this.settings.assertRoom(user.tenantId, 'users');

    Object.assign(employee, { status: UserStatus.ACTIVE, deactivatedAt: null });
    await this.users.update({ id, tenantId: user.tenantId }, { status: employee.status, deactivatedAt: null });
    await this.record(user, 'employee.reactivated', 'user', id);
    return employee;
  }

  /** Their code comes by email again. The person hears it. */
  async appOff(user: AuthUser, id: string): Promise<User> {
    const employee = await this.get(user.tenantId, id);
    await this.auth.appOffFor(employee, user.userId);
    return Object.assign(employee, { appOnAt: null });
  }

  // ============================================================= invitations

  async invite(user: AuthUser, dto: InviteEmployeeDto & { access?: InvitationAccess }): Promise<InvitationSent> {
    if (dto.access?.roles?.length) await this.access.requireScope(user, 'roles.manage');
    await this.assertEmailFree(dto.email);
    // Roles and branches named on the invite must exist now (they are applied on accept).
    const problem = await this.access.findAccessProblem(user.tenantId, dto.access ?? {});
    if (problem) throw EmployeeErrors.accessInvalid(problem);

    const pending = await this.invitations.findOne({
      where: { tenantId: user.tenantId, email: dto.email, status: InvitationStatus.PENDING, expiresAt: MoreThan(new Date()) },
    });
    if (pending) throw EmployeeErrors.invitationPending(dto.email);
    await this.settings.assertRoom(user.tenantId, 'users');

    const token = newToken();
    const invitation = await this.invitations.save(
      this.invitations.create({
        tenantId: user.tenantId,
        email: dto.email,
        fullName: dto.fullName,
        phone: dto.phone ? await this.phone(user.tenantId, dto.phone) : null,
        access: dto.access ?? {},
        tokenHash: sha256(token),
        invitedBy: user.userId,
        expiresAt: daysFromNow(INVITE_DAYS),
      }),
    );
    const sending = await this.sendInvite(invitation, token);
    await this.record(user, 'invitation.sent', 'invitation', invitation.id, { email: invitation.email, emailSent: sending.sent });
    return withSending(user, invitation, sending);
  }

  async listInvitations(tenantId: string, query: ListInvitationsQuery) {
    const now = new Date();
    const where: FindOptionsWhere<Invitation> = { tenantId };
    // "expired" and "pending" depend on the expiry date, since expired isn't stored.
    if (query.status === 'expired') Object.assign(where, { status: InvitationStatus.PENDING, expiresAt: LessThan(now) });
    else if (query.status === 'pending') Object.assign(where, { status: InvitationStatus.PENDING, expiresAt: MoreThan(now) });
    else if (query.status) where.status = query.status as InvitationStatus;

    const [rows, total] = await this.invitations.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    });
    return { data: rows.map(withEffectiveStatus), total, page: query.page, limit: query.limit };
  }

  /** New link and a fresh 7 days. Works for pending and expired invites. */
  async resendInvitation(user: AuthUser, id: string): Promise<InvitationSent> {
    const invitation = await this.getInvitation(user.tenantId, id);
    if (invitation.status !== InvitationStatus.PENDING) throw EmployeeErrors.invitationClosed(invitation.status);
    await this.assertEmailFree(invitation.email);
    if (invitation.expiresAt <= new Date()) await this.settings.assertRoom(user.tenantId, 'users'); // an expired one gave its place back

    const token = newToken();
    Object.assign(invitation, { tokenHash: sha256(token), expiresAt: daysFromNow(INVITE_DAYS) });
    await this.invitations.update({ id, tenantId: user.tenantId }, { tokenHash: invitation.tokenHash, expiresAt: invitation.expiresAt });
    const sending = await this.sendInvite(invitation, token);
    await this.record(user, 'invitation.resent', 'invitation', id, { email: invitation.email, emailSent: sending.sent });
    return withSending(user, invitation, sending);
  }

  async revokeInvitation(user: AuthUser, id: string): Promise<Invitation> {
    const invitation = await this.getInvitation(user.tenantId, id);
    if (invitation.status !== InvitationStatus.PENDING) throw EmployeeErrors.invitationClosed(invitation.status);

    Object.assign(invitation, { status: InvitationStatus.REVOKED, revokedAt: new Date() });
    await this.invitations.update({ id, tenantId: user.tenantId }, { status: invitation.status, revokedAt: invitation.revokedAt });
    await this.record(user, 'invitation.revoked', 'invitation', id, { email: invitation.email });
    return invitation;
  }

  /** True if any Atlas account uses this email (used by bulk checks). */
  emailRegistered(email: string): Promise<boolean> {
    return this.users.exists({ where: { email: email.toLowerCase() } });
  }

  /** True if this business has a pending, unexpired invite for this email (used by bulk checks). */
  hasPendingInvitation(tenantId: string, email: string): Promise<boolean> {
    return this.invitations.exists({
      where: { tenantId, email: email.toLowerCase(), status: InvitationStatus.PENDING, expiresAt: MoreThan(new Date()) },
    });
  }

  /** Finds this business's pending invitation for an email (used by bulk resend). */
  findPendingInvitation(tenantId: string, email: string): Promise<Invitation | null> {
    return this.invitations.findOne({ where: { tenantId, email: email.toLowerCase(), status: InvitationStatus.PENDING } });
  }

  // ------------------------------------------------- public: accepting invites

  /** What the "accept invitation" page shows before the person sets a password. */
  async previewInvitation(token: string) {
    const invitation = await this.usableInvitation(token);
    const tenant = await this.tenants.findOneOrFail({ where: { id: invitation.tenantId } });
    return { businessName: tenant.name, email: invitation.email, fullName: invitation.fullName, expiresAt: invitation.expiresAt, look: await this.settings.signInLook({ tenantId: tenant.id }) };
  }

  /** Creates the account, marks the invite used, and signs the person in. */
  async acceptInvitation(dto: AcceptInvitationDto, ip?: string) {
    const invitation = await this.usableInvitation(dto.token);
    if (await this.users.exists({ where: { email: invitation.email } })) throw EmployeeErrors.emailTaken(invitation.email);
    const passwordHash = await this.auth.hashPassword(dto.password);

    let user: User;
    try {
      user = await this.dataSource.transaction(async (manager) => {
        // "status = pending" in the WHERE makes the link single-use even if clicked twice at once.
        const result = await manager
          .getRepository(Invitation)
          .update({ id: invitation.id, status: InvitationStatus.PENDING }, { status: InvitationStatus.ACCEPTED, acceptedAt: new Date() });
        if (!result.affected) throw EmployeeErrors.invitationInvalid();

        const users = manager.getRepository(User);
        const created = await users.save(
          users.create({
            tenantId: invitation.tenantId,
            email: invitation.email,
            fullName: invitation.fullName,
            phone: invitation.phone,
            passwordHash,
            isOwner: !!invitation.access?.owner && !(await users.exists({ where: { tenantId: invitation.tenantId, isOwner: true } })),
          }),
        );
        // Give them the roles and branches the inviter chose.
        await this.access.applyInvitationAccess(manager, invitation.tenantId, created.id, invitation.access ?? {}, invitation.invitedBy);
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw EmployeeErrors.emailTaken(invitation.email);
      throw err;
    }

    await this.audit.record({
      tenantId: invitation.tenantId,
      actorUserId: user.id,
      action: 'invitation.accepted',
      entityType: 'invitation',
      entityId: invitation.id,
      ip,
    });
    return this.auth.completeSignIn(user, ip, dto.deviceName);
  }

  // ================================================================= helpers

  /** Emails are unique across all of Atlas, not just this business. */
  private async assertEmailFree(email: string) {
    if (await this.users.exists({ where: { email } })) throw EmployeeErrors.emailTaken(email);
  }

  private async getInvitation(tenantId: string, id: string): Promise<Invitation> {
    const invitation = await this.invitations.findOne({ where: { id, tenantId } });
    if (!invitation) throw EmployeeErrors.invitationNotFound();
    return invitation;
  }

  private async usableInvitation(token: string): Promise<Invitation> {
    const invitation = await this.invitations.findOne({ where: { tokenHash: sha256(token) } });
    if (!invitation || invitation.status !== InvitationStatus.PENDING || invitation.expiresAt <= new Date()) {
      throw EmployeeErrors.invitationInvalid();
    }
    return invitation;
  }

  /** Emails the invitation link and says whether it went out. In development, when nothing could be sent, the token is logged instead (never returned). */
  private async sendInvite(invitation: Invitation, token: string): Promise<{ sent: boolean; url: string }> {
    const tenant = await this.tenants.findOne({ where: { id: invitation.tenantId } });
    const url = `${this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'}/accept-invite?token=${encodeURIComponent(token)}`;
    // Somebody from Atlas brings the first people in: that is Atlas's own message.
    const atlas = (await this.dataSource.query(`SELECT 1 FROM platform_admins WHERE id = $1`, [invitation.invitedBy])).length > 0;
    const { subject, html } = await mail(this.dataSource, invitation.tenantId, atlas ? 'atlas.invitation' : 'invitation', { name: invitation.fullName, days: INVITE_DAYS, link: url, ...(atlas && { business: tenant?.name }) });
    const r = await this.messaging.email(invitation.tenantId, invitation.email, subject, html);
    if (!r.sent && this.config.get('NODE_ENV') !== 'production') {
      this.logger.warn(`[DEV ONLY] Invitation token for ${invitation.email}: ${token}`);
    }
    return { sent: r.sent, url };
  }

  private async saveUserCatchingDuplicate(user: User): Promise<User> {
    try {
      return await this.users.save(user);
    } catch (err) {
      if (isUniqueViolation(err)) throw EmployeeErrors.emailTaken(user.email);
      throw err;
    }
  }

  private async phone(tenantId: string, raw: string): Promise<string | null> {
    const { country } = await this.settings.getOrganisation(tenantId);
    return this.settings.normalisePhone(raw, country);
  }

  private record(user: AuthUser, action: string, entityType: string, entityId: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType, entityId, details });
  }
}

// ------------------------------------------------------------------ small helpers

/** `link` is there only for a platform admin when the email didn't go out, so a new business isn't stuck without email set up. */
type InvitationSent = Invitation & { emailSent: boolean; link?: string };
const withSending = (user: AuthUser, invitation: Invitation, { sent, url }: { sent: boolean; url: string }): InvitationSent =>
  Object.assign(withEffectiveStatus(invitation), { emailSent: sent, ...(user.platform && !sent && { link: url }) });

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const daysFromNow = (days: number) => new Date(Date.now() + days * 24 * 60 * 60_000);
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const isUniqueViolation = (err: unknown) =>
  err instanceof QueryFailedError && (err as any).driverError?.code === PG_UNIQUE_VIOLATION;

/** 16 random characters plus a letter and a digit, so it always meets the password rule. */
const generateTemporaryPassword = () => `${randomBytes(12).toString('base64url')}a7`;

/** A pending invite past its expiry date is reported as "expired". */
function withEffectiveStatus(invitation: Invitation): Invitation {
  if (invitation.status === InvitationStatus.PENDING && invitation.expiresAt <= new Date()) {
    invitation.status = InvitationStatus.EXPIRED;
  }
  return invitation;
}
