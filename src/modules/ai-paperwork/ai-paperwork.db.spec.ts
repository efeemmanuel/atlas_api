/**
 * AI paperwork tests against a real Postgres database (separate atlas_test_paperwork database).
 * The AI is faked. Goods receipts use the real ReceiptsService; shipments and costs are stubs whose
 * calls are checked (both are tested in their own modules).
 */
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { SequencesService, TenantSequence } from '../../common/sequences/sequences';
import { openTestDb } from '../../common/testing/test-db';
import { GoodsReceipt, GoodsReceiptLine } from '../inventory/entities/documents.entity';
import { Batch, StockBalance, StockMovement } from '../inventory/entities/stock.entity';
import { ReceiptsService } from '../inventory/receipts.service';
import { StockService } from '../inventory/stock.service';
import { Location, LocationStatus } from '../locations/entities/location.entity';
import { Partner } from '../partners/entities/partner.entity';
import { Product, ProductCategory, Unit } from '../products/entities/product.entity';
import { AiPaperworkService } from './ai-paperwork.service';
import { DocumentCapture, DocumentKind } from './document-capture.entity';

const T = '00000000-0000-4000-8000-0000000000aa';
const LAG = '00000000-0000-4000-8000-0000000000b1';
const ABJ = '00000000-0000-4000-8000-0000000000b2';
const SHP = '00000000-0000-4000-8000-0000000000c1';
const ada = { userId: '00000000-0000-4000-8000-000000000101', tenantId: T, email: 'ada@chifoods.com' };

async function expectError(p: Promise<unknown>, code: string) {
  const err: any = await p.then(() => null, (e) => e);
  expect(err?.getResponse?.()).toMatchObject({ code });
}

describe('AI paperwork (real database, AI faked)', () => {
  let db: DataSource, paperwork: AiPaperworkService;
  let indomie: Product, semovita: Product, dufil: Partner, lagos: Location;
  const ai = { ask: jest.fn() };
  let aiProvider = 'anthropic';
  const integrations = { resolve: async () => ({ provider: aiProvider }) };
  const files = { upload: jest.fn().mockRejectedValue(new Error('no storage')) };
  const shipments = {
    get: jest.fn(async (_t: string, id: string, scope: any) => {
      if (scope !== 'all' && !scope.includes(LAG)) throw new NotFoundException({ code: 'SHIPMENT_NOT_FOUND' });
      return { id, branchId: LAG };
    }),
    assign: jest.fn(async (_u: unknown, id: string) => ({ id, status: 'assigned' })),
  };
  const costTypes = ['Fuel', 'Driver allowance', 'Tolls and levies', 'Loading and offloading', 'Provider fee', 'Other'].map((name, i) => ({ id: `00000000-0000-4000-8000-00000000d00${i}`, name, isActive: true }));
  const costs = { listTypes: async () => costTypes, add: jest.fn(async () => ({ id: '00000000-0000-4000-8000-0000000000e1' })) };
  const pdf = { buffer: Buffer.from('%PDF-1.4'), mimetype: 'application/pdf', originalname: 'invoice.pdf', size: 8 };
  const photo = { buffer: Buffer.from('jpg'), mimetype: 'image/jpeg', originalname: 'receipt.jpg', size: 3 };
  const aiSays = (reading: object) => ai.ask.mockResolvedValueOnce({ text: JSON.stringify(reading), provider: aiProvider, model: 'model-x' });

  beforeAll(async () => {
    db = await openTestDb('atlas_test_paperwork', [DocumentCapture, GoodsReceipt, GoodsReceiptLine, Batch, StockMovement, StockBalance, Location, Partner, Product, ProductCategory, Unit, TenantSequence]);
    const audit = { record: jest.fn() } as unknown as AuditService;
    const products = {
      get: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      assertActiveProduct: async (_t: string, id: string) => db.getRepository(Product).findOneByOrFail({ id }),
      findUnit: async (_t: string, code: string) => ({ code, allowsDecimals: false }),
    };
    const locations = {
      assertActiveLocation: async (_t: string, id: string, scope: any = 'all') => {
        const l = await db.getRepository(Location).findOneByOrFail({ id });
        if (scope !== 'all' && !scope.includes(l.branchId)) throw new NotFoundException({ code: 'LOCATION_NOT_FOUND' });
        return l;
      },
    };
    const partners = { assertActiveSupplier: async (_t: string, id: string) => db.getRepository(Partner).findOneByOrFail({ id }) };
    const stock = new StockService(products as any, db.getRepository(Batch), audit);
    const receipts = new ReceiptsService(db, db.getRepository(GoodsReceipt), db.getRepository(GoodsReceiptLine), stock, locations as any, partners as any, new SequencesService(db), audit);
    paperwork = new AiPaperworkService(db, db.getRepository(DocumentCapture), ai as any, integrations as any, files as any, receipts, shipments as any, costs as any, locations as any, audit);

    indomie = await db.getRepository(Product).save({ tenantId: T, sku: 'IND-40', name: 'Indomie Chicken 40-pack', unitCode: 'CTN', isBatchTracked: true, hasExpiry: true });
    semovita = await db.getRepository(Product).save({ tenantId: T, sku: 'GAL-1', name: 'Golden Penny Semovita 1kg', unitCode: 'BAG' });
    dufil = await db.getRepository(Partner).save({ tenantId: T, code: 'SUP-00001', name: 'Dufil Prima Foods', type: 'business' as any, isSupplier: true, status: 'active' as any });
    lagos = await db.getRepository(Location).save({ tenantId: T, branchId: LAG, code: 'LAG-WH1', name: 'Lagos Main Warehouse', type: 'warehouse' as any, status: LocationStatus.ACTIVE });
  });

  afterAll(async () => db?.destroy());
  beforeEach(() => {
    jest.clearAllMocks();
    aiProvider = 'anthropic';
  });

  it('a supplier invoice becomes a matched draft; saving makes a Draft receipt that moves no stock', async () => {
    aiSays({
      readable: true, supplier: 'DUFIL PRIMA FOODS PLC', reference: 'INV-20931', date: '2026-12-20',
      items: [
        { product: 'Indomie Chicken 40 pack', sku: 'IND-40', quantity: 200, unit: 'CTN', batchNumber: 'b2312', expiresAt: '2027-11-30' },
        { product: 'Dangote Sugar 50kg', quantity: 10, unit: 'bags' },
      ],
    });
    const c = await paperwork.capture(ada, { kind: DocumentKind.RECEIPT, locationId: lagos.id }, pdf, 'all');
    expect(c.draft).toMatchObject({
      supplier: { status: 'matched', id: dufil.id },
      reference: 'INV-20931',
      receivedAt: '2026-12-20',
      lines: [
        { status: 'matched', productId: indomie.id, quantity: 200, batchNumber: 'B2312', expiresAt: '2027-11-30', warnings: [] },
        { status: 'unmatched', productId: null }, // not something this business stocks: never guessed
      ],
      needsAttention: 1,
    });
    expect(ai.ask.mock.calls[0][2].images[0].mimeType).toBe('application/pdf');

    const saved = await paperwork.saveReceipt(ada, c.id, { locationId: lagos.id, supplierPartnerId: dufil.id, reference: 'INV-20931', receivedAt: '2026-12-20', lines: [{ productId: indomie.id, quantity: 200, batchNumber: 'B2312', expiresAt: '2027-11-30' }] } as any, 'all', 'all');
    expect(saved.receipt).toMatchObject({ status: 'draft', reference: 'INV-20931' });
    expect(saved.capture).toMatchObject({ status: 'saved', resultType: 'goods_receipt', resultId: saved.receipt.id, savedBy: ada.userId });
    expect(await db.getRepository(StockMovement).count()).toBe(0); // posting is a separate, human step
    await expectError(paperwork.saveReceipt(ada, c.id, {} as any, 'all', 'all'), 'CAPTURE_NOT_IN_REVIEW');
  });

  it('missing batch and expiry for a product that needs them are flagged', async () => {
    aiSays({ readable: true, supplier: 'Dufil', items: [{ product: 'Indomie chicken', quantity: 50 }, { product: 'Semovita', quantity: 5 }] });
    const c = await paperwork.capture(ada, { kind: DocumentKind.RECEIPT, locationId: lagos.id }, photo, 'all');
    expect(c.draft!.lines[0]).toMatchObject({ status: 'uncertain', productId: indomie.id, warnings: ['This product needs a batch number', 'This product needs an expiry date'] });
    expect(c.draft!.lines[1]).toMatchObject({ status: 'matched', productId: semovita.id, warnings: [] });
  });

  it('a waybill fills the shipment’s carrier details through the normal assign', async () => {
    aiSays({ readable: true, carrier: 'GIG Logistics', carrierContact: '0700 123 4567', waybillNumber: 'GIG-WB-558120', expectedDeliveryDate: '2026-12-27' });
    const c = await paperwork.capture(ada, { kind: DocumentKind.WAYBILL, shipmentId: SHP }, photo, 'all');
    expect(c.draft).toMatchObject({ providerName: 'GIG Logistics', providerReference: 'GIG-WB-558120', expectedDeliveryDate: '2026-12-27', needsAttention: 0 });
    await expectError(paperwork.saveCost(ada, c.id, {} as any, 'all', 'all'), 'WRONG_DOCUMENT_KIND');
    const r = await paperwork.saveWaybill(ada, c.id, { providerName: 'GIG Logistics', providerReference: 'GIG-WB-558120' }, 'all', 'all');
    expect(shipments.assign).toHaveBeenCalledWith(ada, SHP, { provision: 'external', providerName: 'GIG Logistics', providerReference: 'GIG-WB-558120' }, 'all');
    expect(r.capture).toMatchObject({ status: 'saved', resultType: 'shipment', resultId: SHP });
  });

  it('a fuel receipt becomes a delivery cost with the matched type and amount', async () => {
    aiSays({ readable: true, expense: 'Fuel (PMS)', vendor: 'Total Ikeja', amount: 45000, currency: 'NGN', date: '2026-12-22', receiptNumber: 'TOTAL-88123' });
    const c = await paperwork.capture(ada, { kind: DocumentKind.COST, shipmentId: SHP }, photo, 'all');
    expect(c.draft).toMatchObject({ costType: { status: 'matched', id: costTypes[0].id }, amount: 45000, costDate: '2026-12-22', receiptReference: 'TOTAL-88123', needsAttention: 0 });
    await paperwork.saveCost(ada, c.id, { costTypeId: costTypes[0].id, amount: 45000, costDate: '2026-12-22', receiptReference: 'TOTAL-88123' } as any, 'all', 'all');
    expect(costs.add).toHaveBeenCalledWith(ada, SHP, expect.objectContaining({ amount: 45000 }), 'all');
  });

  it('refusals: PDF with OpenAI, wrong file, missing target, out of scope, unreadable', async () => {
    aiProvider = 'openai';
    await expectError(paperwork.capture(ada, { kind: DocumentKind.RECEIPT, locationId: lagos.id }, pdf, 'all'), 'PDF_NOT_SUPPORTED');
    expect(ai.ask).not.toHaveBeenCalled();
    aiProvider = 'anthropic';
    await expectError(paperwork.capture(ada, { kind: DocumentKind.RECEIPT, locationId: lagos.id }, { ...photo, mimetype: 'text/plain' }, 'all'), 'FILE_TYPE_NOT_ALLOWED');
    await expectError(paperwork.capture(ada, { kind: DocumentKind.COST }, photo, 'all'), 'TARGET_REQUIRED');
    await expectError(paperwork.capture(ada, { kind: DocumentKind.RECEIPT, locationId: lagos.id }, undefined, 'all'), 'FILE_REQUIRED');
    await expectError(paperwork.capture(ada, { kind: DocumentKind.COST, shipmentId: SHP }, photo, [ABJ]), 'SHIPMENT_NOT_FOUND');

    aiSays({ readable: false });
    const err: any = await paperwork.capture(ada, { kind: DocumentKind.WAYBILL, shipmentId: SHP }, photo, 'all').catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'AI_UNREADABLE' });
    expect(await db.getRepository(DocumentCapture).findOneByOrFail({ id: err.getResponse().captureId })).toMatchObject({ status: 'unreadable', fileName: 'receipt.jpg' });
  });

  it('branch scope: an Abuja-only user does not see Lagos documents', async () => {
    expect((await paperwork.list(ada, { page: 1, limit: 50 }, [ABJ])).total).toBe(0);
    expect((await paperwork.list(ada, { page: 1, limit: 50, kind: DocumentKind.RECEIPT }, [LAG])).total).toBe(2);
  });
});
