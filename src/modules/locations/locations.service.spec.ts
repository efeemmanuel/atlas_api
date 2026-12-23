/**
 * LocationsService tests, using small in-memory repositories.
 */
import { HttpException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { FindOperator } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { BranchStatus } from '../branches/entities/branch.entity';
import { PartnerStatus } from '../partners/entities/partner.entity';
import { SettingsService } from '../settings/settings.service';
import { LocationStatus, LocationType } from './entities/location.entity';
import { LocationsService } from './locations.service';

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v instanceof FindOperator) {
      const val: any = (v as any).value;
      if (v.type === 'in') return val.includes(row[k]);
      if (v.type === 'ilike') return String(row[k] ?? '').toLowerCase().includes(String(val).replace(/[%\\]/g, '').toLowerCase());
      throw new Error(`unsupported operator ${v.type}`);
    }
    return row[k] === v;
  });
}

class FakeRepo {
  rows: any[] = [];
  constructor(private readonly defaults: object = {}) {}
  create = (d: any) => ({ ...this.defaults, ...d });
  save = async (d: any) => { if (!d.id) { d.id = randomUUID(); this.rows.push(d); } return d; };
  findOne = async (o: any) => this.filter(o.where)[0] ?? null;
  exists = async (o: any) => this.filter(o.where).length > 0;
  findAndCount = async (o: any) => { const r = this.filter(o.where); return [r, r.length]; };
  update = async (where: any, patch: any) => this.filter(where).forEach((r) => Object.assign(r, patch));
  private filter(where: any) {
    const ors = Array.isArray(where) ? where : [where];
    return this.rows.filter((r) => ors.some((w) => matches(r, w)));
  }
}

async function expectError(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getResponse()).toMatchObject({ code });
}

const ada = { userId: 'u-ada', tenantId: 't-1', email: 'ada@chifoods.com' };
const kofi = { userId: 'u-kofi', tenantId: 't-2', email: 'kofi@haulage.com.gh' };
const page = { page: 1, limit: 20 };
const lagosOnly = ['b-lag'];

describe('LocationsService', () => {
  let locations: FakeRepo, partners: FakeRepo;
  let service: LocationsService;

  beforeEach(() => {
    locations = new FakeRepo({ status: LocationStatus.ACTIVE });
    partners = new FakeRepo();
    partners.rows.push(
      { id: 'p-3pl', tenantId: 't-1', name: 'Apapa Storage', status: PartnerStatus.ACTIVE },
      { id: 'p-old', tenantId: 't-1', name: 'Closed Ltd', status: PartnerStatus.INACTIVE },
    );
    const branchRows = [
      { id: 'b-hq', tenantId: 't-1', name: 'Head Office', status: BranchStatus.ACTIVE },
      { id: 'b-lag', tenantId: 't-1', name: 'Lagos Branch', status: BranchStatus.ACTIVE },
      { id: 'b-abj', tenantId: 't-1', name: 'Abuja Branch', status: BranchStatus.INACTIVE },
      { id: 'b-acc', tenantId: 't-2', name: 'Accra', status: BranchStatus.ACTIVE },
    ];
    // Behaves like BranchesService.get: other businesses and out-of-scope branches are "not found".
    const branches = {
      get: async (tenantId: string, id: string, scope: 'all' | string[] = 'all') => {
        const b = branchRows.find((r) => r.id === id && r.tenantId === tenantId);
        if (!b || (scope !== 'all' && !scope.includes(id))) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
        return b;
      },
    };
    const settings = { getOrganisation: async () => ({ country: 'NG' }), normalisePhone: SettingsService.prototype.normalisePhone };
    service = new LocationsService(locations as any, partners as any, branches as any, settings as any, { record: jest.fn() } as unknown as AuditService);
  });

  const warehouse = (code: string, branchId: string) => ({ branchId, code, name: `${code} Warehouse`, type: LocationType.WAREHOUSE });

  it('only shows a Lagos-only user Lagos locations', async () => {
    const hq = await service.create(ada, warehouse('HQ-WH1', 'b-hq'));
    await service.create(ada, warehouse('LAG-WH1', 'b-lag'));
    expect((await service.list('t-1', page, lagosOnly)).data.map((l) => l.code)).toEqual(['LAG-WH1']);
    expect((await service.list('t-1', { ...page, branchId: 'b-hq' }, lagosOnly)).total).toBe(0);
    await expectError(service.get('t-1', hq.id, lagosOnly), 'LOCATION_NOT_FOUND');
    await expectError(service.update(ada, hq.id, { name: 'Mine now' }, lagosOnly), 'LOCATION_NOT_FOUND');
    await expectError(service.create(ada, warehouse('HQ-WH2', 'b-hq'), lagosOnly), 'BRANCH_NOT_FOUND');
  });

  it('refuses a duplicate code in the same business but allows it in another', async () => {
    await service.create(ada, warehouse('LAG-WH1', 'b-lag'));
    await expectError(service.create(ada, warehouse('LAG-WH1', 'b-hq')), 'LOCATION_CODE_TAKEN');
    await expect(service.create(kofi, warehouse('LAG-WH1', 'b-acc'))).resolves.toBeTruthy();
  });

  it('needs an active operator for a third-party warehouse, and only there', async () => {
    const tpw = { branchId: 'b-lag', code: 'APAPA-3PL', name: 'Apapa 3PL', type: LocationType.THIRD_PARTY_WAREHOUSE };
    await expectError(service.create(ada, tpw), 'OPERATOR_REQUIRED');
    await expectError(service.create(ada, { ...tpw, operatorPartnerId: 'p-old' }), 'PARTNER_NOT_FOUND');
    await expectError(service.create(ada, { ...warehouse('X-1', 'b-lag'), operatorPartnerId: 'p-3pl' }), 'OPERATOR_NOT_ALLOWED');
    const loc = await service.create(ada, { ...tpw, operatorPartnerId: 'p-3pl' });
    // Changing the type away drops the operator.
    expect(await service.update(ada, loc.id, { type: LocationType.WAREHOUSE })).toMatchObject({ operatorPartnerId: null });
  });

  it('refuses an inactive branch', async () => {
    await expectError(service.create(ada, warehouse('ABJ-WH1', 'b-abj')), 'BRANCH_INACTIVE');
  });

  it('refuses an inactive location for stock work', async () => {
    const loc = await service.create(ada, { ...warehouse('LAG-WH1', 'b-lag'), contactPhone: '0803 123 4567' });
    expect(loc.contactPhone).toBe('+2348031234567');
    await service.deactivate(ada, loc.id);
    const err = await service.assertActiveLocation('t-1', loc.id).catch((e) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(err.getResponse()).toMatchObject({ code: 'LOCATION_INACTIVE' });
    await expectError(service.deactivate(ada, loc.id), 'LOCATION_ALREADY_INACTIVE');
  });
});
