/**
 * AI order capture tests against a real Postgres database (separate atlas_test_capture database).
 * The AI is faked: each test sets what it "replies". Orders is the real service.
 */
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { StockQueriesService } from '../inventory/stock-queries.service';
import { StockService } from '../inventory/stock.service';
import { Order, OrderLine, OrderStatusHistory } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { AddressType, Partner, PartnerAddress } from '../partners/entities/partner.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { SettingsService } from '../settings/settings.service';
import { AiOrdersService } from './ai-orders.service';
import { match } from './matcher';
import { OrderCapture } from './order-capture.entity';

const T = '00000000-0000-4000-8000-0000000000aa';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ada = { userId: '00000000-0000-4000-8000-000000000101', tenantId: T, email: 'ada@chifoods.com' };
const bayo = { userId: '00000000-0000-4000-8000-000000000102', tenantId: T, email: 'bayo@chifoods.com' };

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

/** Prices aren't fixed here; protection.db.spec.ts tests that. */
const noDiscounts = { priced: async () => undefined, stops: async () => false, ask: async () => undefined } as any;

describe('AI order capture (real database, AI faked)', () => {
  let db: DataSource, captures: AiOrdersService, orders: OrdersService;
  const ai = { ask: jest.fn() };
  const files = { upload: jest.fn() };
  let indomie: Product, indomieOnion: Product, semovita: Product, ngozi: Partner, ikeja: PartnerAddress;
  const aiSays = (reading: object | string) => ai.ask.mockResolvedValueOnce({ text: typeof reading === 'string' ? reading : JSON.stringify(reading), provider: 'anthropic', model: 'claude-sonnet-5-6' });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_capture', [OrderCapture, Order, OrderLine, OrderStatusHistory, Partner, PartnerAddress, Product, ProductCategory, Unit, Batch, StockMovement, StockBalance, TenantSequence]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    };
    // Inventory off: orders don't need ship-from locations or stock.
    const settings = { isModuleEnabled: async () => false, getOrganisation: async () => ({ country: 'NG', currency: 'NGN' }), normalisePhone: SettingsService.prototype.normalisePhone };
    const stock = new StockService(products as any, db.getRepository(Batch), audit);
    const queries = new StockQueriesService(db, db.getRepository(StockMovement), db.getRepository(Batch), {} as any, products as any);
    orders = new OrdersService(db, db.getRepository(Order), db.getRepository(OrderLine), db.getRepository(OrderStatusHistory), db.getRepository(PartnerAddress), stock, queries, { get: async (_t: string, id: string) => ({ id, name: 'Lagos', status: 'active' }) } as any, { assertActiveCustomer: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }), get: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }) } as any, products as any, {} as any, settings as any, new SequencesService(db), audit, noDiscounts);
    captures = new AiOrdersService(db, db.getRepository(OrderCapture), ai as any, files as any, orders, audit);

    const p = (sku: string, name: string, unitCode = 'CTN') => db.getRepository(Product).save({ tenantId: T, sku, name, unitCode });
    indomie = await p('IND-40', 'Indomie Chicken 40-pack');
    indomieOnion = await p('IND-ON', 'Indomie Onion Chicken 40-pack');
    semovita = await p('GAL-1', 'Golden Penny Semovita 1kg', 'BAG');
    ngozi = await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00001', name: 'Mama Ngozi Stores', type: 'business' as any, isCustomer: true, status: 'active' as any });
    await db.getRepository(Partner).save({ tenantId: T, code: 'CUS-00002', name: 'Oba Foods', type: 'business' as any, isCustomer: true, status: 'active' as any });
    ikeja = await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: ngozi.id, type: AddressType.DELIVERY, label: 'Ikeja shop', line1: '12 Market Road', city: 'Ikeja', state: 'Lagos', country: 'NG' });
    await db.getRepository(PartnerAddress).save({ tenantId: T, partnerId: ngozi.id, type: AddressType.DELIVERY, label: 'Yaba shop', line1: '4 Herbert Macaulay Way', city: 'Yaba', state: 'Lagos', country: 'NG', isDefault: true });
  });

  afterAll(async () => db?.destroy());
  beforeEach(() => jest.clearAllMocks());

  const message = 'Good morning. Pls send 50 ctn Indomie chicken and 20 bags semovita to our Ikeja shop. Mama Ngozi Stores';

  it('reads a message and matches customer, address and products; the AI only sees the message', async () => {
    aiSays('```json\n' + JSON.stringify({ readable: true, customer: 'Mama Ngozi Stores', items: [{ product: 'IND-40', quantity: 50, unit: 'ctn' }, { product: 'semovita', quantity: 20, unit: 'bags' }], deliveryAddress: 'Ikeja shop' }) + '\n```');
    const c = await captures.capture(ada, message);
    expect(c.status).toBe('review');
    expect(c.draft).toMatchObject({
      customer: { status: 'matched', id: ngozi.id },
      deliveryAddress: { status: 'matched', id: ikeja.id },
      lines: [
        { lineNumber: 1, status: 'matched', productId: indomie.id, matchedBy: 'code', quantity: 50, warnings: [] },
        { lineNumber: 2, status: 'matched', productId: semovita.id, matchedBy: 'words', quantity: 20, warnings: [] },
      ],
      needsAttention: 0,
    });
    const [prompt, opts] = ai.ask.mock.calls[0].slice(1);
    expect(prompt).toContain('Pls send 50 ctn');
    expect(prompt + opts.system).not.toContain('IND-ON'); // no product list is sent to the AI
    expect(c.sourceText).toBe(message);
    expect(c.aiProvider).toBe('anthropic');
  });

  it('a product the business does not have stays unmatched, never swapped for something similar', async () => {
    aiSays({ readable: true, customer: 'Mama Ngozi', items: [{ product: 'Dangote sugar', quantity: 10, unit: 'bags' }] });
    const c = await captures.capture(ada, 'send 10 bags dangote sugar');
    expect(c.draft!.lines[0]).toMatchObject({ status: 'unmatched', productId: null });
    expect(c.draft!.customer).toMatchObject({ status: 'matched', id: ngozi.id }); // "Mama Ngozi": all words in one customer
    expect(c.draft!.deliveryAddress).toMatchObject({ status: 'matched', id: expect.any(String) }); // none named: their default (Yaba)
    expect(c.draft!.needsAttention).toBe(1);
  });

  it('an ambiguous name is uncertain with suggestions; a unit mismatch is flagged', async () => {
    aiSays({ readable: true, customer: 'Oba', items: [{ product: 'Indomie chicken', quantity: 5 }, { product: 'Indomie Chicken 40-pack', quantity: 3, unit: 'bags' }] });
    const c = await captures.capture(ada, 'Oba here, 5 indomie chicken and 3 bags of the 40 pack');
    expect(c.draft!.lines[0]).toMatchObject({ status: 'uncertain', productId: null });
    expect(c.draft!.lines[0].suggestions.map((s: any) => s.sku).sort()).toEqual(['IND-40', 'IND-ON']);
    expect(c.draft!.lines[1]).toMatchObject({ status: 'uncertain', productId: indomie.id, warnings: ['Message says "bags", product is sold in CTN'] });
    expect(c.draft!.deliveryAddress.status).toBe('unmatched'); // Oba Foods has no address
  });

  it('saving creates a Draft order marked as from AI; nothing is confirmed; a capture is saved only once', async () => {
    aiSays({ readable: true, customer: 'Mama Ngozi Stores', items: [{ product: 'IND-40', quantity: 50, unitPrice: 9500 }], deliveryAddress: 'Ikeja' });
    const c = await captures.capture(ada, message);
    const { capture, order } = await captures.save(bayo, c.id, { branchId: LAG, customerPartnerId: ngozi.id, deliveryAddressId: ikeja.id, lines: [{ productId: indomie.id, quantity: 50, unitPrice: 9500 }] } as any, 'all', 'all');
    expect(order).toMatchObject({ status: 'draft', source: 'ai_message', total: 475000 });
    expect(capture).toMatchObject({ status: 'saved', orderId: order.id, savedBy: bayo.userId, createdBy: ada.userId });
    await expectError(captures.save(bayo, c.id, { branchId: LAG, customerPartnerId: ngozi.id, lines: [{ productId: indomie.id, quantity: 1, unitPrice: 1 }] } as any, 'all', 'all'), 'CAPTURE_NOT_IN_REVIEW');
    await expectError(captures.discard(ada, c.id, 'all'), 'CAPTURE_NOT_IN_REVIEW');
  });

  it('an unreadable message: AI_UNREADABLE, and the attempt is kept', async () => {
    aiSays({ readable: false });
    const err: any = await captures.capture(ada, 'happy new year!!').catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'AI_UNREADABLE' });
    expect(await db.getRepository(OrderCapture).findOneByOrFail({ id: err.getResponse().captureId })).toMatchObject({ status: 'unreadable', sourceText: 'happy new year!!' });
    aiSays('Sorry, I cannot help with that.'); // not JSON at all
    await expectError(captures.capture(ada, 'xyz'), 'AI_UNREADABLE');
  });

  it('a screenshot goes to the AI as an image and is kept when storage is set up', async () => {
    files.upload.mockResolvedValueOnce({ id: '00000000-0000-4000-8000-0000000000f1' });
    aiSays({ readable: true, customer: 'Oba Foods', items: [{ product: 'semovita', quantity: 2 }] });
    const png = { buffer: Buffer.from('fake-png'), mimetype: 'image/png', originalname: 'chat.png', size: 8 };
    const c = await captures.capture(ada, undefined, png);
    expect(ai.ask.mock.calls[0][2].images).toEqual([{ mimeType: 'image/png', base64: Buffer.from('fake-png').toString('base64') }]);
    expect(c).toMatchObject({ hadImage: true, sourceFileId: '00000000-0000-4000-8000-0000000000f1', sourceText: null });
    await expectError(captures.capture(ada, undefined, { ...png, mimetype: 'application/pdf' }), 'IMAGE_TYPE_NOT_ALLOWED');
    await expectError(captures.capture(ada, undefined), 'MESSAGE_REQUIRED');
  });

  it('branch-scoped users see only their own captures', async () => {
    const mine = await captures.list(bayo, { page: 1, limit: 50 }, [LAG]);
    expect(mine.total).toBe(0);
    expect((await captures.list(ada, { page: 1, limit: 50 }, [LAG])).total).toBeGreaterThan(0);
  });

  it('matcher: code, exact name, all words, and no silent guesses', () => {
    const list = [
      { id: '1', code: 'IND-40', name: 'Indomie Chicken 40-pack' },
      { id: '2', code: 'IND-ON', name: 'Indomie Onion Chicken 40-pack' },
    ];
    expect(match('ind-40', list)).toMatchObject({ status: 'matched', id: '1', by: 'code' });
    expect(match('Indomie Onion', list)).toMatchObject({ status: 'matched', id: '2', by: 'words' });
    expect(match('noodles', list)).toMatchObject({ status: 'unmatched', id: null });
    expect(match('', list)).toMatchObject({ status: 'unmatched' });
  });
});
