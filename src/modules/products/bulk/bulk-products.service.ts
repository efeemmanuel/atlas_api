/**
 * Bulk product import from CSV or Excel, using the shared bulk jobs (same flow as employees):
 * upload -> preview -> confirm -> result file.
 *
 * Template columns:
 *   sku, name, description, category, unit, barcode, batch_tracked, has_expiry, reorder_level, weight_kg, volume_m3
 *   category      = an existing category name (case doesn't matter), or empty
 *   unit          = a unit code, e.g. CTN (see GET /units)
 *   batch_tracked = yes / no (also true/false, 1/0); empty = no
 *
 * Each row is checked with the same rules as POST /products (the CreateProductDto checks),
 * then created with ProductsService.create, so single and bulk behave the same.
 */
import { Injectable, OnModuleInit } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BulkJob, BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { BulkJobsService, CheckedRow, FileFormat, UploadedSheet } from '../../../common/bulk/bulk-jobs.service';
import { SheetRow } from '../../../common/bulk/spreadsheet';
import { AuthUser } from '../../../common/decorators/current-user.decorator';
import { CreateProductDto } from '../dto/product.dto';
import { ProductsService } from '../products.service';

export const PRODUCT_COLUMNS = [
  'sku', 'name', 'description', 'category', 'unit', 'barcode',
  'batch_tracked', 'has_expiry', 'reorder_level', 'weight_kg', 'volume_m3',
];
const REQUIRED_COLUMNS = ['sku', 'name', 'unit'];
const TYPE = 'products';

const EXAMPLES: SheetRow[] = [
  { sku: 'IND-40', name: 'Indomie 40-pack', description: '', category: 'Noodles', unit: 'CTN', barcode: '', batch_tracked: 'yes', has_expiry: 'yes', reorder_level: '50', weight_kg: '4.2', volume_m3: '0.02' },
  { sku: 'VEG-OIL-5L', name: 'Vegetable oil 5L', description: '', category: '', unit: 'PCS', barcode: '', batch_tracked: 'no', has_expiry: 'no', reorder_level: '', weight_kg: '4.6', volume_m3: '' },
];

const YES = ['yes', 'y', 'true', '1'];
const NO = ['no', 'n', 'false', '0', ''];

@Injectable()
export class BulkProductsService implements OnModuleInit {
  constructor(
    private readonly bulk: BulkJobsService,
    private readonly products: ProductsService,
  ) {}

  onModuleInit() {
    this.bulk.runs(TYPE, (user, d) => this.runRow(user, d));
  }

  template(format: FileFormat) {
    return this.bulk.template(PRODUCT_COLUMNS, EXAMPLES, format, 'products');
  }

  /** Reads and checks the file. Nothing is created until someone confirms. */
  async upload(user: AuthUser, file: UploadedSheet | undefined): Promise<BulkJob> {
    const rows = await this.bulk.readSheet(file, PRODUCT_COLUMNS, REQUIRED_COLUMNS);
    const seenSkus = new Set<string>();
    const checked: CheckedRow[] = [];
    for (const [i, data] of rows.entries()) {
      data.sku = data.sku.toUpperCase();
      data.unit = data.unit.toUpperCase();
      const problem = await this.checkRow(user.tenantId, data, seenSkus);
      checked.push({
        rowNumber: i + 2, // header is row 1
        data,
        status: problem ? BulkRowStatus.INVALID : BulkRowStatus.VALID,
        errorCode: problem?.code,
        errorMessage: problem?.message,
      });
    }
    return this.bulk.createJob(user, TYPE, file!.originalname, checked);
  }

  /** Returns the first problem with a row, or null if it's fine. */
  private async checkRow(tenantId: string, d: SheetRow, seen: Set<string>): Promise<{ code: string; message: string } | null> {
    for (const col of ['batch_tracked', 'has_expiry']) {
      if (![...YES, ...NO].includes(d[col].toLowerCase())) return { code: 'ROW_YES_NO_INVALID', message: `${col} must be yes or no.` };
    }
    for (const col of ['reorder_level', 'weight_kg', 'volume_m3']) {
      if (d[col] && !Number.isFinite(Number(d[col]))) return { code: 'ROW_NUMBER_INVALID', message: `${col} must be a number.` };
    }

    // Same field checks as POST /products.
    const dto = plainToInstance(CreateProductDto, toDto(d, undefined));
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) return { code: 'ROW_INVALID', message: Object.values(errors[0].constraints ?? {})[0] ?? 'Invalid row.' };

    if (seen.has(d.sku)) return { code: 'ROW_DUPLICATE_IN_FILE', message: `SKU ${d.sku} appears more than once in this file.` };
    seen.add(d.sku);

    if (dto.hasExpiry && !dto.isBatchTracked) return { code: 'EXPIRY_NEEDS_BATCH', message: 'Turn on batch tracking to record expiry dates.' };
    const existing = await this.products.findBySku(tenantId, d.sku);
    if (existing) return { code: 'SKU_TAKEN', message: `SKU ${d.sku} is already used by ${existing.name}.` };
    try {
      await this.products.findUnit(tenantId, d.unit);
    } catch {
      return { code: 'UNIT_NOT_FOUND', message: `Unit "${d.unit}" doesn't exist.` };
    }
    if (d.category && !(await this.products.findCategoryByName(tenantId, d.category))) {
      return { code: 'CATEGORY_NOT_FOUND', message: `Category "${d.category}" doesn't exist.` };
    }
    return null;
  }

  // ------------------------------------------------------- job actions

  get(tenantId: string, id: string) {
    return this.bulk.get(tenantId, TYPE, id);
  }

  listRows(tenantId: string, id: string, status?: BulkRowStatus) {
    return this.bulk.listRows(tenantId, TYPE, id, status);
  }

  confirm(user: AuthUser, id: string) {
    return this.bulk.confirm(user, TYPE, id);
  }

  /** Runs straight away (used by tests; confirm() runs it in the background). */
  run(user: AuthUser, job: BulkJob) {
    return this.bulk.run(user, job, (d) => this.runRow(user, d));
  }

  cancel(user: AuthUser, id: string) {
    return this.bulk.cancel(user, TYPE, id);
  }

  result(tenantId: string, id: string, format: FileFormat) {
    return this.bulk.result(tenantId, TYPE, id, PRODUCT_COLUMNS, format);
  }

  /** Creates the product with the same method as POST /products. */
  private async runRow(user: AuthUser, d: SheetRow) {
    const category = d.category ? await this.products.findCategoryByName(user.tenantId, d.category) : null;
    if (d.category && !category) {
      throw Object.assign(new Error(`Category "${d.category}" doesn't exist.`), { code: 'CATEGORY_NOT_FOUND' });
    }
    await this.products.create(user, plainToInstance(CreateProductDto, toDto(d, category?.id)));
  }
}

/** A spreadsheet row as the plain object POST /products would receive. */
function toDto(d: SheetRow, categoryId: string | undefined) {
  const num = (v: string) => (v === '' ? undefined : Number(v));
  return {
    sku: d.sku,
    name: d.name,
    description: d.description || undefined,
    categoryId,
    unitCode: d.unit,
    barcode: d.barcode || undefined,
    isBatchTracked: YES.includes(d.batch_tracked.toLowerCase()),
    hasExpiry: YES.includes(d.has_expiry.toLowerCase()),
    reorderLevel: num(d.reorder_level),
    weightKg: num(d.weight_kg),
    volumeM3: num(d.volume_m3),
  };
}
