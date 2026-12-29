/** Two people editing the same rider (real database): the second save from an old form is refused, and nothing it typed is lost. */
import { DataSource } from 'typeorm';
import { Branch } from '../modules/branches/entities/branch.entity';
import { Driver } from '../modules/drivers/entities/driver.entity';
import { DriversService } from '../modules/drivers/drivers.service';
import { openTestDb } from './testing/test-db';

const T = '00000000-0000-4000-8000-0000000000aa';
const ada = { userId: '00000000-0000-4000-8000-0000000000a1', tenantId: T, email: 'ada@okororiders.com' };
const musa = { ...ada, userId: '00000000-0000-4000-8000-0000000000a2' };

describe('Two people editing (real database)', () => {
  let db: DataSource, drivers: DriversService, id: string;
  beforeAll(async () => {
    db = await openTestDb('atlas_test_unchanged', [Driver, Branch]);
    const branch = await db.getRepository(Branch).save({ tenantId: T, code: 'IKJ', name: 'Ikeja', status: 'active' } as any);
    id = (await db.getRepository(Driver).save({ tenantId: T, branchId: branch.id, code: 'DRV-1', fullName: 'Kunle Ade', phone: '+2348030000000', licenceNumber: 'L1', licenceExpiresAt: '2030-01-01', employmentType: 'employee' } as any)).id;
    const none: any = {};
    drivers = new DriversService(db.getRepository(Driver), none, none, { assertFields: jest.fn() } as any, { record: jest.fn() } as any);
  });
  afterAll(() => db?.destroy());

  it('the later save from an old form is refused; the first one stays', async () => {
    const opened = (await drivers.get(T, id)).updatedAt.toISOString(); // both open the form
    await drivers.update(ada, id, { fullName: 'Kunle Adeyemi', updatedAt: opened });
    await expect(drivers.update(musa, id, { fullName: 'Kunle A.', updatedAt: opened })).rejects.toMatchObject({ response: { code: 'CHANGED_MEANWHILE' } });
    expect((await drivers.get(T, id)).fullName).toBe('Kunle Adeyemi');
    // With the new one, it saves.
    await drivers.update(musa, id, { fullName: 'Kunle A.', updatedAt: (await drivers.get(T, id)).updatedAt.toISOString() });
    expect((await drivers.get(T, id)).fullName).toBe('Kunle A.');
  });

  it('two saves from the same form at the same moment: only one gets through', async () => {
    const opened = (await drivers.get(T, id)).updatedAt.toISOString();
    const got = await Promise.allSettled([drivers.update(ada, id, { fullName: 'One', updatedAt: opened }), drivers.update(musa, id, { fullName: 'Two', updatedAt: opened })]);
    expect(got.filter((g) => g.status === 'fulfilled')).toHaveLength(1);
  });

  it('without updatedAt (older pages) it saves as before', async () => {
    await drivers.update(ada, id, { fullName: 'Kunle Ade' });
    expect((await drivers.get(T, id)).fullName).toBe('Kunle Ade');
  });
});
