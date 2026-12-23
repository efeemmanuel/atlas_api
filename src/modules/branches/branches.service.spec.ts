/**
 * Unit tests for BranchesService and the module switch on branch creation,
 * using a small in-memory repository instead of Postgres.
 */
import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { ModuleGuard } from '../settings/module.guard';
import { SettingsService } from '../settings/settings.service';
import { BranchesController } from './branches.controller';
import { BranchesService } from './branches.service';
import { BranchStatus } from './entities/branch.entity';

// ------------------------------------------------------------ in-memory repository

let seq = 0;

/** Equality, plus ILike('%text%') as a case-insensitive "contains". */
const fieldMatches = (value: any, cond: any) =>
  cond instanceof FindOperator
    ? String(value).toLowerCase().includes(String(cond.value).replace(/%/g, '').replace(/\\/g, '').toLowerCase())
    : value === cond;
const matches = (row: any, where: any): boolean =>
  Array.isArray(where) ? where.some((w) => matches(row, w)) : Object.entries(where).every(([k, v]) => fieldMatches(row[k], v));

class FakeRepo {
  rows: any[] = [];
  manager = { getRepository: () => this };
  create(data: object) { return { status: BranchStatus.ACTIVE, isDefault: false, address: {}, ...data }; }
  async save(row: any) {
    if (this.rows.some((r) => r !== row && r.tenantId === row.tenantId && r.code === row.code)) {
      throw new Error('unique violation (not expected: the service checks first)');
    }
    if (!row.id) { row.id = `b-${++seq}`; this.rows.push(row); }
    return row;
  }
  async findOne({ where }: any) { return this.rows.find((r) => matches(r, where)) ?? null; }
  async exists({ where }: any) { return this.rows.some((r) => matches(r, where)); }
  async findAndCount({ where, skip, take }: any) {
    const hits = this.rows.filter((r) => matches(r, where)).sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
    return [hits.slice(skip, skip + take), hits.length];
  }
  async update(where: any, changes: object) { this.rows.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, changes)); }
}

const owner: AuthUser = { userId: 'u-owner', tenantId: 't-1', email: 'ada@chifoods.com' };
const staff: AuthUser = { userId: 'u-staff', tenantId: 't-1', email: 'obi@chifoods.com' };
const otherOwner: AuthUser = { userId: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh' };
const page = { page: 1, limit: 20 };

async function expectError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

describe('BranchesService', () => {
  let repo: FakeRepo;
  let audit: { record: jest.Mock };
  let service: BranchesService;

  beforeEach(() => {
    repo = new FakeRepo();
    const settings = {
      getOrganisation: async () => ({ country: 'NG' }),
      normalisePhone: SettingsService.prototype.normalisePhone,
      assertRoom: async () => undefined, // limits are tested in platform.db.spec.ts
    };
    audit = { record: jest.fn() };
    service = new BranchesService(repo as any, settings as any, audit as unknown as AuditService);
  });

  const lagos = () => service.create(owner, { code: 'LAG', name: 'Lagos Branch', contactPhone: '0803 123 4567' });

  it('gives every business a default "Head Office" branch, listed first', async () => {
    await lagos();
    const { data, total } = await service.list('t-1', page);
    expect(total).toBe(2);
    expect(data[0]).toMatchObject({ code: 'HQ', name: 'Head Office', isDefault: true });
  });

  it('creates a branch with the phone in international format', async () => {
    const b = await lagos();
    expect(b).toMatchObject({ code: 'LAG', contactPhone: '+2348031234567', createdBy: 'u-owner' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'branch.created' }));
  });

  it('refuses a duplicate code in the same business, naming the branch that has it', async () => {
    await lagos();
    await expectError(service.create(owner, { code: 'LAG', name: 'Lekki' }), 'BRANCH_CODE_TAKEN');
  });

  it('allows the same code in another business', async () => {
    await lagos();
    await expect(service.create(otherOwner, { code: 'LAG', name: 'Lagos Depot' })).resolves.toMatchObject({ tenantId: 't-2' });
  });

  it("returns BRANCH_NOT_FOUND for another business's branch", async () => {
    const b = await lagos();
    await expectError(service.get('t-2', b.id), 'BRANCH_NOT_FOUND');
    await expectError(service.deactivate(otherOwner, b.id), 'BRANCH_NOT_FOUND');
  });

  it('refuses to deactivate the default branch', async () => {
    const { data } = await service.list('t-1', page);
    await expectError(service.deactivate(owner, data[0].id), 'BRANCH_IS_DEFAULT');
  });

  it('deactivates and reactivates, refusing repeats', async () => {
    const b = await lagos();
    await service.deactivate(owner, b.id);
    await expectError(service.deactivate(owner, b.id), 'BRANCH_ALREADY_INACTIVE');
    await expectError(service.assertActiveBranch('t-1', b.id), 'BRANCH_INACTIVE');

    // Still visible while inactive.
    expect((await service.get('t-1', b.id)).status).toBe(BranchStatus.INACTIVE);

    await service.activate(owner, b.id);
    await expectError(service.activate(owner, b.id), 'BRANCH_ALREADY_ACTIVE');
  });

  it('edits only the fields sent and checks a new code is free', async () => {
    const b = await lagos();
    await service.create(owner, { code: 'ABJ', name: 'Abuja Branch' });
    const edited = await service.update(owner, b.id, { name: 'Lagos Mainland', code: undefined });
    expect(edited).toMatchObject({ name: 'Lagos Mainland', code: 'LAG', contactPhone: '+2348031234567' });
    await expectError(service.update(owner, b.id, { code: 'ABJ' }), 'BRANCH_CODE_TAKEN');
  });

  it('branch-limited people only see their branches; others look like "not found"', async () => {
    const lag = await lagos();
    const { data } = await service.list('t-1', page, [lag.id]);
    expect(data.map((b) => b.code)).toEqual(['LAG']);
    const hq = (await service.list('t-1', page)).data.find((b) => b.code === 'HQ')!;
    await expectError(service.get('t-1', hq.id, [lag.id]), 'BRANCH_NOT_FOUND');
    await expectError(service.update(staff, hq.id, { name: 'X' }, [lag.id]), 'BRANCH_NOT_FOUND');
  });

  it('creating a branch needs access to all branches', async () => {
    await expectError(service.create(staff, { code: 'KAN', name: 'Kano' }, ['some-branch']), 'PERMISSION_DENIED');
  });

  it('searches by code or name and filters by status', async () => {
    await lagos();
    const abj = await service.create(owner, { code: 'ABJ', name: 'Abuja Branch' });
    await service.deactivate(owner, abj.id);

    expect((await service.list('t-1', { ...page, search: 'lag' })).data.map((b) => b.code)).toEqual(['LAG']);
    expect((await service.list('t-1', { ...page, search: 'abuja' })).data.map((b) => b.code)).toEqual(['ABJ']);
    expect((await service.list('t-1', { ...page, status: BranchStatus.INACTIVE })).data.map((b) => b.code)).toEqual(['ABJ']);
  });
});

describe('Creating a branch needs Branch management switched on', () => {
  const contextFor = (enabled: boolean) => {
    const settings = { isModuleEnabled: jest.fn().mockResolvedValue(enabled) };
    const guard = new ModuleGuard(new Reflector(), settings as any);
    const context = {
      getHandler: () => BranchesController.prototype.create,
      getClass: () => BranchesController,
      switchToHttp: () => ({ getRequest: () => ({ user: owner }) }),
    } as unknown as ExecutionContext;
    return { guard, context, settings };
  };

  it('refuses with MODULE_DISABLED when it is off', async () => {
    const { guard, context, settings } = contextFor(false);
    await expectError(guard.canActivate(context), 'MODULE_DISABLED');
    expect(settings.isModuleEnabled).toHaveBeenCalledWith('t-1', 'branches');
  });

  it('allows it when it is on', async () => {
    const { guard, context } = contextFor(true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});
