/**
 * AiPaperworkService (F29): document photo / PDF → AI reading → matched draft → a person saves.
 *
 *   receipt   supplier invoice or delivery note → Draft goods receipt (posting stays a separate step)
 *   waybill   carrier waybill → the shipment's external carrier, contact and waybill number
 *   cost      fuel / toll / loading receipt → a delivery cost on the shipment
 *
 * The AI is only given the document. Matching against this business's records happens here,
 * with the same rules as order capture: matched / uncertain / unmatched, never guessed.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { CaptureErrors } from '../ai-orders/ai-orders.errors';
import { parseReading } from '../ai-orders/ai-orders.service';
import { match } from '../ai-orders/matcher';
import { CaptureStatus } from '../ai-orders/order-capture.entity';
import { CostsService } from '../costs/costs.service';
import { CreateCostDto } from '../costs/dto/cost.dto';
import { CreateReceiptDto } from '../inventory/dto/inventory.dto';
import { ReceiptsService } from '../inventory/receipts.service';
import { IntegrationKind } from '../integrations/integration.entity';
import { IntegrationErrors } from '../integrations/integrations.errors';
import { IntegrationsService } from '../integrations/integrations.service';
import { AiService, FilesService } from '../integrations/senders.service';
import { LocationsService } from '../locations/locations.service';
import { Partner, PartnerStatus } from '../partners/entities/partner.entity';
import { Product, ProductStatus } from '../products/entities/product.entity';
import { Provision } from '../shipments/shipment.entity';
import { ShipmentsService } from '../shipments/shipments.service';
import { PaperworkErrors } from './ai-paperwork.errors';
import { CaptureDocumentDto, ListDocumentsQuery, SaveWaybillDto } from './dto/document.dto';
import { DocumentCapture, DocumentKind } from './document-capture.entity';

export const DOCUMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BATCH = /^[A-Z0-9/._-]{1,50}$/;

const COMMON = `You read business documents for a logistics company in Nigeria. Copy what is written; do not invent, correct or guess.
Use null for anything not on the document. Dates as YYYY-MM-DD. Amounts as plain numbers (no commas or currency signs).
Reply with JSON only, no other text. If this is not the kind of document described, or you cannot read it, reply {"readable": false}.`;

export const PROMPTS: Record<DocumentKind, string> = {
  [DocumentKind.RECEIPT]: `${COMMON}
The document is a supplier invoice or delivery note for goods received. Shape:
{"readable": true, "supplier": string|null, "reference": string|null, "date": string|null,
 "items": [{"product": string, "sku": string|null, "quantity": number|null, "unit": string|null, "batchNumber": string|null, "manufacturedAt": string|null, "expiresAt": string|null}]}`,
  [DocumentKind.WAYBILL]: `${COMMON}
The document is a waybill from a transport company carrying goods. Shape:
{"readable": true, "carrier": string|null, "carrierContact": string|null, "waybillNumber": string|null, "pickupDate": string|null, "expectedDeliveryDate": string|null, "receiverName": string|null, "notes": string|null}`,
  [DocumentKind.COST]: `${COMMON}
The document is a receipt for a delivery expense (fuel, toll, loading, parking, repairs and similar). Shape:
{"readable": true, "expense": string|null, "vendor": string|null, "amount": number|null, "currency": string|null, "date": string|null, "receiptNumber": string|null}`,
};

export interface UploadedDocument {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

@Injectable()
export class AiPaperworkService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(DocumentCapture) private readonly captures: Repository<DocumentCapture>,
    private readonly ai: AiService,
    private readonly integrations: IntegrationsService,
    private readonly files: FilesService,
    private readonly receipts: ReceiptsService,
    private readonly shipments: ShipmentsService,
    private readonly costs: CostsService,
    private readonly locations: LocationsService,
    private readonly audit: AuditService,
  ) {}

  async capture(user: AuthUser, dto: CaptureDocumentDto, file: UploadedDocument | undefined, scope: BranchScope) {
    if (!file) throw PaperworkErrors.fileRequired();
    if (!DOCUMENT_TYPES.includes(file.mimetype)) throw PaperworkErrors.fileType();

    // What the document is for, inside the user's branches.
    let branchId: string;
    if (dto.kind === DocumentKind.RECEIPT) {
      if (!dto.locationId) throw PaperworkErrors.targetRequired('warehouse (where the goods arrive)');
      branchId = (await this.locations.assertActiveLocation(user.tenantId, dto.locationId, scope)).branchId;
    } else {
      if (!dto.shipmentId) throw PaperworkErrors.targetRequired('shipment');
      branchId = (await this.shipments.get(user.tenantId, dto.shipmentId, scope)).branchId;
    }

    const provider = await this.integrations.resolve(user.tenantId, IntegrationKind.AI);
    if (!provider) throw IntegrationErrors.notConfigured('AI');
    if (file.mimetype === 'application/pdf' && provider.provider === 'openai') throw PaperworkErrors.pdfNotSupported('OpenAI');

    const reply = await this.ai.ask(user.tenantId, 'Read this document.', {
      system: PROMPTS[dto.kind],
      maxTokens: 2000,
      images: [{ mimeType: file.mimetype, base64: file.buffer.toString('base64') }],
    });
    const sourceFileId = await this.files.upload(user, file).then((f) => f.id, () => null);
    const reading = parseReading(reply.text) as Record<string, any> | null;
    const readable = !!reading && reading.readable !== false && hasContent(dto.kind, reading);

    const capture = await this.captures.save(
      this.captures.create({
        tenantId: user.tenantId,
        kind: dto.kind,
        status: readable ? CaptureStatus.REVIEW : CaptureStatus.UNREADABLE,
        locationId: dto.locationId ?? null,
        shipmentId: dto.shipmentId ?? null,
        branchId,
        fileName: file.originalname.slice(0, 255),
        mimeType: file.mimetype,
        sourceFileId,
        aiProvider: reply.provider,
        aiModel: reply.model,
        aiReading: reading,
        aiRaw: reply.text.slice(0, 20_000),
        draft: readable ? await this.draftFor(user.tenantId, dto.kind, reading!) : null,
        createdBy: user.userId,
      }),
    );
    await this.record(user, readable ? 'document_capture.read' : 'document_capture.unreadable', capture.id, { kind: dto.kind, provider: reply.provider });
    if (!readable) throw CaptureErrors.unreadable(capture.id);
    return capture;
  }

  async list(user: AuthUser, q: ListDocumentsQuery, scope: BranchScope) {
    const qb = this.captures.createQueryBuilder('c').where('c.tenant_id = :t', { t: user.tenantId });
    if (scope !== 'all') qb.andWhere('c.branch_id IN (:...b)', { b: scope });
    if (q.status) qb.andWhere('c.status = :s', { s: q.status });
    if (q.kind) qb.andWhere('c.kind = :k', { k: q.kind });
    const [data, total] = await qb.orderBy('c.created_at', 'DESC').skip((q.page - 1) * q.limit).take(q.limit).getManyAndCount();
    return { data, total, page: q.page, limit: q.limit };
  }

  async get(user: AuthUser, id: string, scope: BranchScope) {
    const c = await this.captures.findOne({ where: { id, tenantId: user.tenantId } });
    if (!c || (scope !== 'all' && !scope.includes(c.branchId))) throw CaptureErrors.notFound();
    return c;
  }

  // =================================================================== saves

  /** Draft goods receipt: no stock moves until someone posts it. */
  async saveReceipt(user: AuthUser, id: string, dto: CreateReceiptDto, viewScope: BranchScope, receiveScope: BranchScope) {
    const c = await this.open(user, id, DocumentKind.RECEIPT, viewScope);
    const receipt = await this.receipts.create(user, dto, receiveScope);
    return this.saved(user, c, 'goods_receipt', receipt.id, { receipt });
  }

  /** The shipment goes to the external carrier on the waybill. */
  async saveWaybill(user: AuthUser, id: string, dto: SaveWaybillDto, viewScope: BranchScope, manageScope: BranchScope) {
    const c = await this.open(user, id, DocumentKind.WAYBILL, viewScope);
    const shipment = await this.shipments.assign(user, c.shipmentId!, { provision: Provision.EXTERNAL, ...dto }, manageScope);
    return this.saved(user, c, 'shipment', shipment.id, { shipment });
  }

  async saveCost(user: AuthUser, id: string, dto: CreateCostDto, viewScope: BranchScope, recordScope: BranchScope) {
    const c = await this.open(user, id, DocumentKind.COST, viewScope);
    const cost = await this.costs.add(user, c.shipmentId!, dto, recordScope);
    return this.saved(user, c, 'delivery_cost', cost.id, { cost });
  }

  async discard(user: AuthUser, id: string, scope: BranchScope) {
    const c = await this.get(user, id, scope);
    if (c.status !== CaptureStatus.REVIEW) throw CaptureErrors.notInReview(c.status);
    await this.captures.update({ id }, { status: CaptureStatus.DISCARDED, discardedBy: user.userId });
    await this.record(user, 'document_capture.discarded', id);
    return this.get(user, id, scope);
  }

  private async open(user: AuthUser, id: string, kind: DocumentKind, scope: BranchScope) {
    const c = await this.get(user, id, scope);
    if (c.kind !== kind) throw PaperworkErrors.wrongKind(c.kind);
    if (c.status !== CaptureStatus.REVIEW) throw CaptureErrors.notInReview(c.status);
    return c;
  }

  private async saved<T extends object>(user: AuthUser, c: DocumentCapture, resultType: string, resultId: string, result: T) {
    await this.captures.update({ id: c.id }, { status: CaptureStatus.SAVED, resultType, resultId, savedBy: user.userId, savedAt: new Date() });
    await this.record(user, 'document_capture.saved', c.id, { kind: c.kind, resultType, resultId });
    return { capture: await this.captures.findOneByOrFail({ id: c.id }), ...result };
  }

  // ================================================================ matching

  private async draftFor(tenantId: string, kind: DocumentKind, r: Record<string, any>) {
    const date = (v: unknown) => (typeof v === 'string' && DATE.test(v) ? v : null);

    if (kind === DocumentKind.RECEIPT) {
      const m = this.dataSource.manager;
      const [suppliers, products] = await Promise.all([
        m.find(Partner, { where: { tenantId, isSupplier: true, status: PartnerStatus.ACTIVE }, select: { id: true, code: true, name: true } }),
        m.find(Product, { where: { tenantId, status: ProductStatus.ACTIVE }, select: { id: true, sku: true, name: true, unitCode: true, isBatchTracked: true, hasExpiry: true } }),
      ]);
      const supplier = match(r.supplier, suppliers);
      const candidates = products.map((p) => ({ id: p.id, code: p.sku, name: p.name }));
      const lines = (r.items as any[]).map((item, i) => {
        // A SKU printed on the invoice is the strongest hint; otherwise the description.
        const bySku = item.sku ? match(item.sku, candidates) : null;
        const found = bySku?.status === 'matched' ? bySku : match(item.product, candidates);
        const product = products.find((p) => p.id === found.id);
        const batch = typeof item.batchNumber === 'string' ? item.batchNumber.trim().toUpperCase() : null;
        const warnings: string[] = [];
        if (!(Number(item.quantity) > 0)) warnings.push('Quantity not read');
        if (batch && !BATCH.test(batch)) warnings.push(`Batch "${batch}" has characters Atlas doesn't accept`);
        if (product?.isBatchTracked && !batch) warnings.push('This product needs a batch number');
        if (product?.hasExpiry && !date(item.expiresAt)) warnings.push('This product needs an expiry date');
        return {
          lineNumber: i + 1,
          text: item.product,
          sku: item.sku ?? null,
          quantity: Number(item.quantity) > 0 ? Number(item.quantity) : null,
          unit: item.unit ?? null,
          batchNumber: batch,
          manufacturedAt: date(item.manufacturedAt),
          expiresAt: date(item.expiresAt),
          status: found.status === 'matched' && warnings.length ? 'uncertain' : found.status,
          productId: found.id,
          suggestions: found.suggestions.map((s) => ({ id: s.id, sku: s.code, name: s.name })),
          warnings,
        };
      });
      return {
        supplier: { text: r.supplier ?? null, status: supplier.status, id: supplier.id, suggestions: supplier.suggestions },
        reference: r.reference ?? null,
        receivedAt: date(r.date),
        lines,
        needsAttention: [supplier.status, ...lines.map((l) => l.status)].filter((s) => s !== 'matched').length,
      };
    }

    if (kind === DocumentKind.WAYBILL) {
      const warnings = [!r.carrier && 'Carrier name not read', !r.waybillNumber && 'Waybill number not read'].filter(Boolean);
      return {
        providerName: r.carrier ?? null,
        providerContact: r.carrierContact ?? null,
        providerReference: r.waybillNumber ?? null,
        pickupDate: date(r.pickupDate),
        expectedDeliveryDate: date(r.expectedDeliveryDate),
        receiverName: r.receiverName ?? null,
        notes: r.notes ?? null,
        warnings,
        needsAttention: warnings.length,
      };
    }

    const types = await this.costs.listTypes(tenantId);
    const type = match(r.expense, types.filter((t) => t.isActive).map((t) => ({ id: t.id, code: t.name, name: t.name })));
    const amount = Number(r.amount) > 0 ? Math.round(Number(r.amount) * 100) / 100 : null;
    const warnings = [!amount && 'Amount not read', r.currency && !/^(NGN|₦|N)$/i.test(String(r.currency).trim()) && `Currency on the receipt is ${r.currency}`].filter(Boolean);
    return {
      costType: { text: r.expense ?? null, status: type.status, id: type.id, suggestions: type.suggestions.map((s) => ({ id: s.id, name: s.name })) },
      amount,
      currency: r.currency ?? null,
      costDate: date(r.date),
      receiptReference: r.receiptNumber ?? null,
      vendor: r.vendor ?? null,
      warnings,
      needsAttention: (type.status === 'matched' ? 0 : 1) + warnings.length,
    };
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'document_capture', entityId: id, details });
  }
}

/** Did the AI find anything useful for this kind? */
function hasContent(kind: DocumentKind, r: Record<string, any>) {
  if (kind === DocumentKind.RECEIPT) return Array.isArray(r.items) && r.items.length > 0;
  if (kind === DocumentKind.WAYBILL) return !!(r.carrier || r.waybillNumber);
  return r.amount != null || !!r.expense;
}
