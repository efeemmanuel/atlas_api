/** A business's own logo and what the sign-in page shows, against a real Postgres database (atlas_test_logo, emptied on every run). */
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DataSource } from 'typeorm';
import { FormRules } from './entities/form-rules.entity';
import { openTestDb } from '../../common/testing/test-db';
import { Tenant, TenantStatus } from '../auth/entities/tenant.entity';
import { lookOf } from '../templates/mail';
import { BusinessLogo } from './entities/business-logo.entity';
import { OrganisationSettings } from './entities/organisation-settings.entity';
import { LogoController, SaveLogoDto } from './logo.controller';
import { LogoService } from './logo.service';
import { SettingsService } from './settings.service';

jest.setTimeout(60_000);
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe("A business's own look (real database)", () => {
  let db: DataSource, settings: SettingsService, logos: LogoController, A: string, B: string;
  const user = (tenantId: string) => ({ userId: '00000000-0000-4000-8000-0000000000a1', tenantId, email: 'ada@example.com' });
  beforeAll(async () => {
    db = await openTestDb('atlas_test_logo', [FormRules, Tenant, OrganisationSettings, BusinessLogo]);
    settings = new SettingsService(db.getRepository(OrganisationSettings), db.getRepository(Tenant), db, { record: jest.fn() } as any);
    logos = new LogoController(new LogoService(db.getRepository(BusinessLogo), settings));
    [A, B] = await Promise.all([['Adebayo Dispatch', 'adebayo'], ['Swift Riders', 'swift']].map(async ([name, slug]) => {
      const t = await db.getRepository(Tenant).save({ name, slug, country: 'NG' });
      await settings.getOrganisation(t.id);
      return t.id;
    }));
  });
  afterAll(() => db?.destroy());
  const bytes = async (r: Awaited<ReturnType<LogoController['show']>>) => { const c: Buffer[] = []; for await (const x of r.getStream()) c.push(x as Buffer); return Buffer.concat(c).toString('base64'); };

  it('keeps a logo of its own, at a new address each time', async () => {
    const { logoUrl } = await logos.save(user(A), { image: `data:image/png;base64,${PNG}` });
    expect(logoUrl).toMatch(new RegExp(`^/api/logos/${A}/\\d+$`));
    expect(await bytes(await logos.show(A))).toBe(PNG);
    await expect(logos.show(B)).rejects.toMatchObject({ response: { code: 'LOGO_NOT_FOUND' } });
    expect((await settings.getOrganisation(B)).logoUrl).toBeNull();
    // An email needs the whole address.
    expect((await lookOf(db.manager, A)).logoUrl).toMatch(/^https?:\/\/.+\/api\/logos\//);
  });

  it('takes only a real PNG', async () => {
    const wrong = (image: string) => validateSync(plainToInstance(SaveLogoDto, { image })).length;
    expect(wrong(`data:image/png;base64,${PNG}`)).toBe(0);
    expect(wrong(`data:image/svg+xml;base64,${PNG}`)).toBe(1);
    expect(wrong(`data:image/png;base64,${'A'.repeat(420_000)}`)).toBe(1);
    await expect(logos.save(user(B), { image: `data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}` })).rejects.toMatchObject({ response: { code: 'LOGO_NOT_PICTURE' } });
  });

  it('shows the name, logo and colour before sign-in, and nothing else', async () => {
    await settings.updateOrganisation(user(A), { brandColor: '#7c3aed' });
    const look = await settings.signInLook({ slug: 'adebayo' });
    expect(look).toEqual({ name: 'Adebayo Dispatch', slug: 'adebayo', brandColor: '#7c3aed', logoUrl: expect.stringContaining('/api/logos/') });
    expect(await settings.signInLook({ tenantId: A })).toEqual(look);
    expect(await settings.signInLook({ slug: 'nobody' })).toBeNull();
    await db.getRepository(Tenant).update(A, { status: TenantStatus.SUSPENDED });
    expect(await settings.signInLook({ slug: 'adebayo' })).toBeNull();
  });
});
