/**
 * Unit tests for EmployeesService (employees + invitations),
 * using small in-memory repositories instead of Postgres.
 */
import { ForbiddenException, HttpException, Logger } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { Tenant } from '../auth/entities/tenant.entity';
import { User, UserStatus } from '../auth/entities/user.entity';
import { SettingsService } from '../settings/settings.service';
import { EmployeesService } from './employees.service';
import { Invitation, InvitationStatus } from './entities/invitation.entity';

// ------------------------------------------------------------ in-memory repository

let seq = 0;

/** Supports plain equality plus the TypeORM operators the service uses. */
function fieldMatches(value: any, cond: any): boolean {
  if (!(cond instanceof FindOperator)) return value === cond;
  switch (cond.type) {
    case 'moreThan': return value > cond.value;
    case 'lessThan': return value < cond.value;
    case 'ilike': return String(value).toLowerCase().includes(String(cond.value).replace(/[%\\]/g, '').toLowerCase());
    default: throw new Error(`operator ${cond.type} not faked`);
  }
}
const matches = (row: any, where: any): boolean =>
  Array.isArray(where) ? where.some((w) => matches(row, w)) : Object.entries(where).every(([k, v]) => fieldMatches(row[k], v));

class FakeRepo {
  rows: any[] = [];
  constructor(private defaults: object = {}) {}
  create(data: object) { return { ...this.defaults, ...data }; }
  async save(row: any) { if (!row.id) { row.id = `id-${++seq}`; row.createdAt = new Date(); this.rows.push(row); } return row; }
  async findOne({ where }: any) { return this.rows.find((r) => matches(r, where)) ?? null; }
  async findOneOrFail({ where }: any) { return (await this.findOne({ where })) ?? Promise.reject(new Error('not found')); }
  async exists({ where }: any) { return this.rows.some((r) => matches(r, where)); }
  async findAndCount({ where, skip, take }: any) { const hits = this.rows.filter((r) => matches(r, where)); return [hits.slice(skip, skip + take), hits.length]; }
  async update(where: any, changes: object) {
    const hits = this.rows.filter((r) => matches(r, where));
    hits.forEach((r) => Object.assign(r, changes));
    return { affected: hits.length };
  }
}

const owner: AuthUser = { userId: 'u-owner', tenantId: 't-1', email: 'ada@chifoods.com' };
const staffUser: AuthUser = { userId: 'u-staff', tenantId: 't-1', email: 'obi@chifoods.com' };
const page = { page: 1, limit: 20 };

async function expectError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

describe('EmployeesService', () => {
  let users: FakeRepo;
  let invitations: FakeRepo;
  let auth: { hashPassword: jest.Mock; revokeAllRefreshTokens: jest.Mock; completeSignIn: jest.Mock };
  let access: { isLastActiveAdmin: jest.Mock; findAccessProblem: jest.Mock; applyInvitationAccess: jest.Mock; requireScope: jest.Mock };
  let email: jest.Mock;
  let audit: { record: jest.Mock };
  let service: EmployeesService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    users = new FakeRepo({ status: UserStatus.ACTIVE, isOwner: false, mustChangePassword: false, deactivatedAt: null });
    invitations = new FakeRepo({ status: InvitationStatus.PENDING, acceptedAt: null, revokedAt: null });
    const tenants = new FakeRepo();
    users.rows.push(
      { id: 'u-owner', tenantId: 't-1', email: 'ada@chifoods.com', fullName: 'Ada Okafor', isOwner: true, status: UserStatus.ACTIVE },
      { id: 'u-staff', tenantId: 't-1', email: 'obi@chifoods.com', fullName: 'Obi Nwosu', isOwner: false, status: UserStatus.ACTIVE },
      { id: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh', fullName: 'Kofi Mensah', isOwner: true, status: UserStatus.ACTIVE },
    );
    tenants.rows.push({ id: 't-1', name: 'Chi Foods Ltd' });

    auth = {
      hashPassword: jest.fn(async (p: string) => `hashed:${p}`),
      revokeAllRefreshTokens: jest.fn(),
      completeSignIn: jest.fn(async (user: User) => ({ accessToken: 'access', refreshToken: 'refresh', user })),
    };
    const byEntity = new Map<unknown, FakeRepo>([[User, users], [Invitation, invitations], [Tenant, tenants]]);
    const dataSource = { query: async () => [], transaction: (work: any) => work({ getRepository: (cls: unknown) => byEntity.get(cls) }) };
    const settings = { getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone, assertRoom: async () => undefined, signInLook: async () => ({ themed: true, name: 'Chi Foods Ltd', theme: 'midnight' }) };
    const config = { get: () => 'test' };
    access = {
      isLastActiveAdmin: jest.fn(async () => false),
      findAccessProblem: jest.fn(async () => null),
      applyInvitationAccess: jest.fn(),
      requireScope: jest.fn(async () => 'all'),
    };
    email = jest.fn(async () => ({ sent: false }));
    audit = { record: jest.fn() };
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    service = new EmployeesService(
      users as any, invitations as any, tenants as any, dataSource as any,
      auth as any, settings as any, audit as unknown as AuditService, config as any, access as any,
      { email, sms: async () => ({ sent: false }) } as any,
    );
  });

  afterEach(() => warn.mockRestore());

  /** The invite token is only written to the dev log; read it from there. */
  const lastToken = () => String(warn.mock.calls.at(-1)?.[0]).split(': ').pop()!;
  const inviteTunde = () => service.invite(owner, { fullName: 'Tunde Bello', email: 'tunde@chifoods.com', phone: '0803 123 4567' });

  // ------------------------------------------------------------- employees
  describe('employees', () => {
    it("lists only this business's employees, with search", async () => {
      const all = await service.list('t-1', page);
      expect(all.data.map((u) => u.email).sort()).toEqual(['ada@chifoods.com', 'obi@chifoods.com']);
      const found = await service.list('t-1', { ...page, search: 'obi' });
      expect(found.data.map((u) => u.fullName)).toEqual(['Obi Nwosu']);
    });

    it("returns EMPLOYEE_NOT_FOUND for another business's employee", async () => {
      await expectError(service.get('t-1', 'u-kofi'), 'EMPLOYEE_NOT_FOUND');
    });

    it('adds an employee with a temporary password they must change', async () => {
      const { employee, temporaryPassword } = await service.create(owner, { fullName: 'Tunde Bello', email: 'tunde@chifoods.com' });
      expect(temporaryPassword).toMatch(/^(?=.*[A-Za-z])(?=.*\d).{10,}$/);
      expect(employee).toMatchObject({ tenantId: 't-1', mustChangePassword: true, passwordHash: `hashed:${temporaryPassword}` });
    });

    it('refuses an email that already has an Atlas account, in any business', async () => {
      await expectError(service.create(owner, { fullName: 'Kofi', email: 'kofi@haulage.com.gh' }), 'EMAIL_ALREADY_REGISTERED');
    });

    it('deactivates: signs the person out everywhere and keeps the record', async () => {
      const e = await service.deactivate(owner, 'u-staff');
      expect(e).toMatchObject({ status: UserStatus.DEACTIVATED });
      expect(e.deactivatedAt).toBeInstanceOf(Date);
      expect(auth.revokeAllRefreshTokens).toHaveBeenCalledWith('u-staff');
      await expectError(service.deactivate(owner, 'u-staff'), 'EMPLOYEE_ALREADY_DEACTIVATED');

      await service.reactivate(owner, 'u-staff');
      expect((await service.get('t-1', 'u-staff')).status).toBe(UserStatus.ACTIVE);
      await expectError(service.reactivate(owner, 'u-staff'), 'EMPLOYEE_ALREADY_ACTIVE');
    });

    it("won't deactivate yourself or the owner", async () => {
      await expectError(service.deactivate(owner, 'u-owner'), 'CANNOT_DEACTIVATE_SELF');
      await expectError(service.deactivate(staffUser, 'u-owner'), 'OWNER_PROTECTED');
    });

    it("won't deactivate the last active administrator", async () => {
      access.isLastActiveAdmin.mockResolvedValueOnce(true);
      await expectError(service.deactivate(owner, 'u-staff'), 'LAST_ADMIN');
    });

    it('refuses an invite naming a role that does not exist', async () => {
      access.findAccessProblem.mockResolvedValueOnce({ code: 'ROLE_NOT_FOUND', message: 'Role "Pilot" doesn\'t exist.' });
      await expectError(service.invite(owner, { fullName: 'T', email: 't@chifoods.com', access: { roles: ['Pilot'] } } as any), 'ROLE_NOT_FOUND');
    });

    it('edits name and phone, normalising the phone', async () => {
      const e = await service.update(owner, 'u-staff', { phone: '0803 123 4567' });
      expect(e).toMatchObject({ fullName: 'Obi Nwosu', phone: '+2348031234567' });
    });
  });

  // ----------------------------------------------------------- invitations
  describe('invitations', () => {
    it('stores only a hash of the link token, never the token itself', async () => {
      const inv = await inviteTunde();
      expect(inv.tokenHash).toHaveLength(64);
      expect(inv.tokenHash).not.toBe(lastToken());
      expect(inv.phone).toBe('+2348031234567');
    });

    it('naming a role needs the permission to give roles; without a role anyone who may invite can', async () => {
      access.requireScope.mockRejectedValue(new ForbiddenException({ code: 'PERMISSION_DENIED' }));
      const person = { fullName: 'Bisi Ade', email: 'bisi@chifoods.com' };
      await expectError(service.invite(staffUser, { ...person, access: { roles: ['Administrator'] } }), 'PERMISSION_DENIED');
      expect(access.requireScope).toHaveBeenCalledWith(staffUser, 'roles.assign');
      expect(invitations.rows).toHaveLength(0);
      expect(email).not.toHaveBeenCalled();
      await service.invite(staffUser, { ...person, access: { roles: [] } });
      expect(invitations.rows).toHaveLength(1);
    });

    it('says whether the email really went out, when inviting and resending', async () => {
      const inv = await inviteTunde();
      expect(inv.emailSent).toBe(false);
      email.mockResolvedValue({ sent: true });
      expect((await service.resendInvitation(owner, inv.id)).emailSent).toBe(true);
    });

    it('refuses a second pending invite for the same email', async () => {
      await inviteTunde();
      await expectError(inviteTunde(), 'INVITATION_PENDING');
    });

    it('refuses inviting an email that already has an account', async () => {
      await expectError(service.invite(owner, { fullName: 'Obi', email: 'obi@chifoods.com' }), 'EMAIL_ALREADY_REGISTERED');
    });

    it('accepting creates the account in the right business and signs in', async () => {
      await inviteTunde();
      const token = lastToken();
      // The accept page also gets the business's sign-in look (only there when the business switched it on).
      expect(await service.previewInvitation(token)).toMatchObject({ businessName: 'Chi Foods Ltd', email: 'tunde@chifoods.com', look: { themed: true, theme: 'midnight' } });

      const res: any = await service.acceptInvitation({ token, password: 'Lagos2026secure' });
      expect(res.user).toMatchObject({ tenantId: 't-1', email: 'tunde@chifoods.com', passwordHash: 'hashed:Lagos2026secure' });
      expect(invitations.rows[0].status).toBe(InvitationStatus.ACCEPTED);
    });

    it('a link works only once', async () => {
      await inviteTunde();
      const token = lastToken();
      await service.acceptInvitation({ token, password: 'Lagos2026secure' });
      await expectError(service.acceptInvitation({ token, password: 'Lagos2026secure' }), 'INVITATION_INVALID');
    });

    it('a link fails after 7 days, and the invite shows as expired', async () => {
      await inviteTunde();
      invitations.rows[0].expiresAt = new Date(Date.now() - 1000);
      await expectError(service.acceptInvitation({ token: lastToken(), password: 'Lagos2026secure' }), 'INVITATION_INVALID');
      const { data } = await service.listInvitations('t-1', { ...page, status: 'expired' });
      expect(data.map((i) => i.status)).toEqual([InvitationStatus.EXPIRED]);
    });

    it('a revoked link fails', async () => {
      const inv = await inviteTunde();
      await service.revokeInvitation(owner, inv.id);
      await expectError(service.acceptInvitation({ token: lastToken(), password: 'Lagos2026secure' }), 'INVITATION_INVALID');
      await expectError(service.revokeInvitation(owner, inv.id), 'INVITATION_CLOSED');
    });

    it('resend gives a new link: the old one stops working', async () => {
      const inv = await inviteTunde();
      const oldToken = lastToken();
      await service.resendInvitation(owner, inv.id);
      const newToken = lastToken();
      expect(newToken).not.toBe(oldToken);
      await expectError(service.previewInvitation(oldToken), 'INVITATION_INVALID');
      await expect(service.previewInvitation(newToken)).resolves.toBeDefined();
    });

    it("can't touch another business's invitation", async () => {
      const inv = await inviteTunde();
      await expectError(service.revokeInvitation({ userId: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh' }, inv.id), 'INVITATION_NOT_FOUND');
    });
  });
});
