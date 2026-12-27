/** Saved layouts against a real Postgres database (atlas_test_layouts, emptied on every run). */
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { DataSource } from 'typeorm';
import { openTestDb } from '../../common/testing/test-db';
import { ScreenLayout } from './entities/screen-layout.entity';
import { LayoutsController, SaveLayoutDto, ScreenParam } from './layouts.controller';
import { LayoutsService } from './layouts.service';

jest.setTimeout(60_000);

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const ada = { userId: id('a1'), tenantId: id('aa'), email: 'ada@chifoods.com' };
const musa = { ...ada, userId: id('a2') };
const other = { userId: id('a3'), tenantId: id('ab'), email: 'bola@ezefoods.com' };
const screen = { screen: 'command-center' };
const one = [{ id: 'map', x: 0, y: 0, w: 12, h: 8 }];
const two = [{ id: 'vehicles', x: 3, y: 1, w: 4, h: 4 }];

describe('Saved layouts (real database)', () => {
  let db: DataSource, layouts: LayoutsController;
  beforeAll(async () => {
    db = await openTestDb('atlas_test_layouts', [ScreenLayout]);
    layouts = new LayoutsController(new LayoutsService(db.getRepository(ScreenLayout)));
  });
  afterAll(() => db?.destroy());

  it('keeps one per person, and a starting one for the business', async () => {
    expect(await layouts.get(ada, screen)).toEqual({ mine: null, start: null });
    await layouts.saveStart(ada, screen, { panels: one });
    await layouts.save(musa, screen, { panels: one });
    await layouts.save(musa, screen, { panels: two });
    expect(await layouts.get(musa, screen)).toEqual({ mine: two, start: one });
    expect(await layouts.get(ada, screen)).toEqual({ mine: null, start: one });
    expect(await layouts.get(other, screen)).toEqual({ mine: null, start: null });
    expect(await layouts.get(musa, { screen: 'elsewhere' })).toEqual({ mine: null, start: null });
    await layouts.reset(musa, screen);
    expect(await layouts.get(musa, screen)).toEqual({ mine: null, start: one });
    await layouts.resetStart(ada, screen);
    expect(await layouts.get(ada, screen)).toEqual({ mine: null, start: null });
  });

  it('refuses what is not a layout', () => {
    const ok = (panels: unknown) => validateSync(plainToInstance(SaveLayoutDto, { panels })).length === 0;
    expect(ok(one)).toBe(true);
    expect(ok([])).toBe(true);
    expect(ok([...one, ...one])).toBe(false);
    expect(ok([{ ...one[0], x: -1 }])).toBe(false);
    expect(ok([{ ...one[0], w: 1.5 }])).toBe(false);
    expect(ok([{ ...one[0], id: '<b>' }])).toBe(false);
    expect(ok('map')).toBe(false);
    expect(validateSync(plainToInstance(ScreenParam, { screen: 'Bad Name' }))).toHaveLength(1);
  });
});
