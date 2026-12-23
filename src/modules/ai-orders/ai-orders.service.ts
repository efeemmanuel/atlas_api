/**
 * AiOrdersService (F28): customer message → AI reading → matched draft → a person saves a Draft order.
 *
 *   capture   the business's AI reads the text / screenshot and replies in a fixed JSON shape;
 *             we match it to this business's records (matcher.ts) and keep everything
 *   save      the person's corrected order (normal CreateOrderDto) becomes a Draft order with
 *             source = ai_message; confirming is the normal order step, done by a person
 *   discard   nothing is created
 *
 * The AI is only given the message. Customer and product lists never leave the database.
 */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../../common/audit/audit.service';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { BranchScope } from '../access/access.service';
import { AiService, FilesService } from '../integrations/senders.service';
import { CreateOrderDto } from '../orders/dto/order.dto';
import { OrderSource } from '../orders/order.entity';
import { OrdersService } from '../orders/orders.service';
import { AddressType, Partner, PartnerAddress, PartnerStatus } from '../partners/entities/partner.entity';
import { Product, ProductStatus } from '../products/entities/product.entity';
import { CaptureErrors } from './ai-orders.errors';
import { ListCapturesQuery } from './dto/capture.dto';
import { match, words } from './matcher';
import { CaptureStatus, OrderCapture } from './order-capture.entity';

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export const CAPTURE_SYSTEM_PROMPT = `You read customer order messages (WhatsApp, SMS, email) for a distribution business in Nigeria.
Extract the order exactly as written. Do not invent or correct product names, and do not guess anything that is not in the message.
Reply with JSON only, no other text, in this shape:
{"readable": true, "customer": string|null, "items": [{"product": string, "quantity": number|null, "unit": string|null, "unitPrice": number|null}],
 "deliveryAddress": string|null, "contactName": string|null, "contactPhone": string|null, "deliveryDate": "YYYY-MM-DD"|null, "reference": string|null, "notes": string|null}
If the message is not an order or you cannot read it, reply {"readable": false}.`;

export interface CaptureImage {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

@Injectable()
export class AiOrdersService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(OrderCapture) private readonly captures: Repository<OrderCapture>,
    private readonly ai: AiService,
    private readonly files: FilesService,
    private readonly orders: OrdersService,
    private readonly audit: AuditService,
  ) {}

  async capture(user: AuthUser, text: string | undefined, image?: CaptureImage) {
    if (!text && !image) throw CaptureErrors.nothingGiven();
    if (image && !IMAGE_TYPES.includes(image.mimetype)) throw CaptureErrors.imageType();

    // Ask first: with no AI provider this refuses (NOT_CONFIGURED) before anything is stored.
    const prompt = text ? `Customer message:\n"""\n${text}\n"""` : 'The customer message is in the screenshot.';
    const reply = await this.ai.ask(user.tenantId, prompt, {
      system: CAPTURE_SYSTEM_PROMPT,
      maxTokens: 1500,
      images: image ? [{ mimeType: image.mimetype, base64: image.buffer.toString('base64') }] : [],
    });

    // Keep the screenshot when storage is set up; without storage the capture still works.
    let sourceFileId: string | null = null;
    if (image) sourceFileId = await this.files.upload(user, image).then((f) => f.id, () => null);

    const reading = parseReading(reply.text);
    const readable = !!reading && reading.readable !== false && Array.isArray(reading.items) && reading.items.length > 0;
    const capture = await this.captures.save(
      this.captures.create({
        tenantId: user.tenantId,
        status: readable ? CaptureStatus.REVIEW : CaptureStatus.UNREADABLE,
        sourceText: text ?? null,
        sourceFileId,
        hadImage: !!image,
        aiProvider: reply.provider,
        aiModel: reply.model,
        aiReading: reading,
        aiRaw: reply.text.slice(0, 20_000),
        draft: readable ? await this.matchAll(user.tenantId, reading!) : null,
        createdBy: user.userId,
      }),
    );
    await this.record(user, readable ? 'order_capture.read' : 'order_capture.unreadable', capture.id, { provider: reply.provider, model: reply.model });
    if (!readable) throw CaptureErrors.unreadable(capture.id);
    return capture;
  }

  async list(user: AuthUser, q: ListCapturesQuery, scope: BranchScope) {
    // Captures aren't tied to a branch until saved: branch-scoped users see their own.
    const where = { tenantId: user.tenantId, ...(q.status && { status: q.status }), ...(scope !== 'all' && { createdBy: user.userId }) };
    const [data, total] = await this.captures.findAndCount({ where, order: { createdAt: 'DESC' }, skip: (q.page - 1) * q.limit, take: q.limit });
    return { data, total, page: q.page, limit: q.limit };
  }

  async get(user: AuthUser, id: string, scope: BranchScope) {
    const c = await this.captures.findOne({ where: { id, tenantId: user.tenantId } });
    if (!c || (scope !== 'all' && c.createdBy !== user.userId)) throw CaptureErrors.notFound();
    return c;
  }

  /** The person's corrected order becomes a Draft. Nothing is confirmed here. */
  async save(user: AuthUser, id: string, dto: CreateOrderDto, viewScope: BranchScope, orderScope: BranchScope) {
    const c = await this.get(user, id, viewScope);
    if (c.status !== CaptureStatus.REVIEW) throw CaptureErrors.notInReview(c.status);
    const order = await this.orders.create(user, dto, orderScope, OrderSource.AI_MESSAGE);
    await this.captures.update({ id }, { status: CaptureStatus.SAVED, orderId: order.id, savedBy: user.userId, savedAt: new Date() });
    await this.record(user, 'order_capture.saved', id, { orderId: order.id, number: order.number });
    return { capture: await this.get(user, id, viewScope), order };
  }

  async discard(user: AuthUser, id: string, scope: BranchScope) {
    const c = await this.get(user, id, scope);
    if (c.status !== CaptureStatus.REVIEW) throw CaptureErrors.notInReview(c.status);
    await this.captures.update({ id }, { status: CaptureStatus.DISCARDED, discardedBy: user.userId });
    await this.record(user, 'order_capture.discarded', id);
    return this.get(user, id, scope);
  }

  // ================================================================ matching

  private async matchAll(tenantId: string, r: Reading) {
    const m = this.dataSource.manager;
    const [customers, products] = await Promise.all([
      m.find(Partner, { where: { tenantId, isCustomer: true, status: PartnerStatus.ACTIVE }, select: { id: true, code: true, name: true } }),
      m.find(Product, { where: { tenantId, status: ProductStatus.ACTIVE }, select: { id: true, sku: true, name: true, unitCode: true } }),
    ]);
    const customer = match(r.customer, customers);

    let address: { status: string; id: string | null; suggestions: { id: string; label: string }[] } = { status: 'unmatched', id: null, suggestions: [] };
    if (customer.id) {
      const addresses = await m.find(PartnerAddress, { where: { tenantId, partnerId: customer.id, type: AddressType.DELIVERY } });
      const label = (a: PartnerAddress) => [a.label, a.line1, a.city, a.state].filter(Boolean).join(', ');
      const want = words(r.deliveryAddress ?? '');
      const hits = want.length ? addresses.filter((a) => want.every((w) => words(label(a)).some((h) => h.startsWith(w)))) : [];
      const fallback = addresses.find((a) => a.isDefault) ?? (addresses.length === 1 ? addresses[0] : undefined);
      if (hits.length === 1) address = { status: 'matched', id: hits[0].id, suggestions: [] };
      else if (!r.deliveryAddress && fallback) address = { status: 'matched', id: fallback.id, suggestions: [] }; // none named: the default
      else address = { status: addresses.length ? 'uncertain' : 'unmatched', id: null, suggestions: (hits.length ? hits : addresses).slice(0, 5).map((a) => ({ id: a.id, label: label(a) })) };
    }

    const lines = (r.items ?? []).map((item, i) => {
      const found = match(item.product, products.map((p) => ({ id: p.id, code: p.sku, name: p.name })));
      const product = products.find((p) => p.id === found.id);
      const warnings: string[] = [];
      if (item.quantity == null || !(Number(item.quantity) > 0)) warnings.push('Quantity not given');
      if (product && item.unit && normaliseUnit(item.unit) !== normaliseUnit(product.unitCode)) {
        warnings.push(`Message says "${item.unit}", product is sold in ${product.unitCode}`);
      }
      return {
        lineNumber: i + 1,
        text: item.product,
        quantity: item.quantity ?? null,
        unit: item.unit ?? null,
        unitPrice: item.unitPrice ?? null,
        status: found.status === 'matched' && warnings.length ? 'uncertain' : found.status,
        productId: found.id,
        matchedBy: found.by ?? null,
        suggestions: found.suggestions.map((s) => ({ id: s.id, sku: s.code, name: s.name })),
        warnings,
      };
    });

    return {
      customer: { text: r.customer ?? null, status: customer.status, id: customer.id, suggestions: customer.suggestions },
      deliveryAddress: { text: r.deliveryAddress ?? null, ...address },
      contactName: r.contactName ?? null,
      contactPhone: r.contactPhone ?? null,
      deliveryDate: /^\d{4}-\d{2}-\d{2}$/.test(r.deliveryDate ?? '') ? r.deliveryDate : null,
      reference: r.reference ?? null,
      notes: r.notes ?? null,
      lines,
      needsAttention: [customer.status, address.status, ...lines.map((l) => l.status)].filter((s) => s !== 'matched').length,
    };
  }

  private record(user: AuthUser, action: string, id: string, details?: Record<string, unknown>) {
    return this.audit.record({ tenantId: user.tenantId, actorUserId: user.userId, action, entityType: 'order_capture', entityId: id, details });
  }
}

interface Reading {
  readable?: boolean;
  customer?: string | null;
  items?: { product: string; quantity?: number | null; unit?: string | null; unitPrice?: number | null }[];
  deliveryAddress?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  deliveryDate?: string | null;
  reference?: string | null;
  notes?: string | null;
}

/** The model's JSON, even when wrapped in ```json fences or a sentence. */
export function parseReading(text: string): Reading | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const r = JSON.parse(text.slice(start, end + 1));
    if (Array.isArray(r.items)) r.items = r.items.filter((i: any) => i && typeof i.product === 'string' && i.product.trim());
    return r;
  } catch {
    return null;
  }
}

const UNIT_WORDS: Record<string, string> = { carton: 'ctn', cartons: 'ctn', ctn: 'ctn', ctns: 'ctn', piece: 'pcs', pieces: 'pcs', pcs: 'pcs', pc: 'pcs', bag: 'bag', bags: 'bag', kg: 'kg', kgs: 'kg' };
const normaliseUnit = (u: string) => UNIT_WORDS[u.trim().toLowerCase()] ?? u.trim().toLowerCase();
