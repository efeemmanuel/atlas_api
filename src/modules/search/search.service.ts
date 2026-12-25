/**
 * SearchService: one box that finds records of every kind, for the search bar.
 *
 * Each kind has its own permission, module and branch column, the same as its own list route.
 * A kind the person may not see, or whose module is off, is never queried.
 */
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';

interface Kind {
  type: string;
  table: string;
  permission: string;
  module?: string;
  /** Shown first; exact and "starts with" matches on it come on top. */
  title: string;
  note: string;
  /** Other columns that match. */
  also?: string[];
  /** Any one of these being in the person's branches is enough. None: the whole business shares the record. */
  branches?: string[];
  only?: string;
}

const HIRED = '(SELECT v.registration_number FROM vehicles v WHERE v.id = vehicle_hires.vehicle_id)';
const KINDS: Kind[] = [
  { type: 'hire', table: 'vehicle_hires', permission: 'hires.view', module: 'hires', title: 'number', note: HIRED, also: [HIRED], branches: ['branch_id'] },
  { type: 'invoice', table: 'sales_invoices', permission: 'invoices.view', module: 'invoices', title: 'number', note: "bill_to->>'name'", also: ["bill_to->>'name'"], branches: ['branch_id'] },
  { type: 'order', table: 'orders', permission: 'orders.view', module: 'orders', title: 'number', note: 'status::text', also: ['customer_reference'], branches: ['branch_id'] },
  { type: 'shipment', table: 'shipments', permission: 'shipments.view', module: 'shipments', title: 'number', note: 'status::text', also: ['receiver_name', 'provider_reference'], branches: ['branch_id'] },
  { type: 'route', table: 'routes', permission: 'shipments.view', module: 'routes', title: 'number', note: "to_char(day, 'FMDD Mon YYYY')", branches: ['branch_id'] },
  { type: 'transfer', table: 'transfers', permission: 'transfers.view', module: 'transfers', title: 'number', note: 'status::text', branches: ['source_branch_id', 'destination_branch_id'] },
  { type: 'customer', table: 'partners', permission: 'partners.view', module: 'customers', title: 'name', note: 'code', also: ['code', 'phone', 'email'], only: 'is_customer' },
  { type: 'supplier', table: 'partners', permission: 'partners.view', module: 'suppliers', title: 'name', note: 'code', also: ['code', 'phone', 'email'], only: 'is_supplier' },
  { type: 'product', table: 'products', permission: 'products.view', module: 'products', title: 'name', note: 'sku', also: ['sku', 'barcode'] },
  { type: 'location', table: 'locations', permission: 'locations.view', module: 'locations', title: 'name', note: 'code', also: ['code'], branches: ['branch_id'] },
  { type: 'vehicle', table: 'vehicles', permission: 'vehicles.view', module: 'fleet', title: 'registration_number', note: 'code', also: ['code', 'make', 'model'], branches: ['branch_id'] },
  { type: 'driver', table: 'drivers', permission: 'drivers.view', module: 'fleet', title: 'full_name', note: 'code', also: ['code', 'phone', 'licence_number'], branches: ['branch_id'] },
  { type: 'goods_receipt', table: 'goods_receipts', permission: 'inventory.view', module: 'stock_records', title: 'number', note: 'status::text', also: ['reference'], branches: ['branch_id'] },
  { type: 'production', table: 'production_receipts', permission: 'production.view', module: 'production', title: 'number', note: 'status::text', also: ['batch_number'], branches: ['branch_id'] },
  { type: 'job', table: 'process_runs', permission: 'processes.view', module: 'plans', title: 'title', note: "number || ' · ' || status", also: ['number'], branches: ['branch_id'] },
  { type: 'employee', table: 'users', permission: 'employees.view', title: 'full_name', note: 'email', also: ['email'] },
];

/** At most this many of each kind. */
export const PER_KIND = 5;
/** At most this many in all. */
export const MAX_RESULTS = 30;

export interface SearchHit {
  type: string;
  id: string;
  title: string;
  note: string | null;
}

@Injectable()
export class SearchService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
  ) {}

  async search(user: AuthUser, q: string): Promise<{ data: SearchHit[] }> {
    const [granted, modules] = await Promise.all([
      this.access.getAccess(user.tenantId, user.userId),
      this.dataSource.query(`SELECT module_key FROM tenant_modules WHERE tenant_id = $1 AND enabled = true`, [user.tenantId]) as Promise<{ module_key: string }[]>,
    ]);
    const on = new Set(modules.map((m) => m.module_key));

    const text = q.replace(/[\\%_]/g, (c) => `\\${c}`);
    const params: unknown[] = [user.tenantId, `%${text}%`, `${text}%`];
    // Phones are kept as +234...: "0803 123" is looked for as "803123".
    const digits = /^[+\d\s()-]+$/.test(q) ? q.replace(/\D/g, '').replace(/^0+/, '') : '';
    const param = (value: unknown) => `$${params.push(value)}`;
    const parts: string[] = [];
    KINDS.forEach((k, i) => {
      const match = (c: string) => `${c} ILIKE ${c === 'phone' && digits.length >= 4 ? param(`%${digits}%`) : '$2'}`;
      const scope = granted.get(k.permission);
      if (!scope || (k.module && !on.has(k.module))) return;
      // A hidden phone or number must not be found by guessing it either.
      const secret = (c: string) => (c === 'licence_number' ? 'numbers' : c === 'phone' || c === 'email' ? (k.table === 'partners' ? 'customers' : 'staff') : '');
      const open = (c: string) => !user.hidden?.includes(secret(c));
      const where = [`tenant_id = $1`, `(${[k.title, ...(k.also ?? []).filter(open)].map(match).join(' OR ')})`];
      if (k.only) where.push(k.only);
      if (k.branches && scope !== 'all') {
        const mine = param(scope);
        where.push(`(${k.branches.map((c) => `${c} = ANY(${mine}::uuid[])`).join(' OR ')})`);
      }
      const rank = `(${k.title} ILIKE $3)::int`;
      parts.push(
        `(SELECT '${k.type}' AS type, id, ${k.title} AS title, ${open(k.note) ? k.note : 'NULL'} AS note, ${rank} AS rank, ${i} AS kind
            FROM ${k.table} WHERE ${where.join(' AND ')} ORDER BY rank DESC, created_at DESC LIMIT ${PER_KIND})`,
      );
    });
    if (!parts.length) return { data: [] };
    const rows: (SearchHit & { rank: number; kind: number })[] = await this.dataSource.query(
      `SELECT * FROM (${parts.join(' UNION ALL ')}) hits ORDER BY rank DESC, kind, title LIMIT ${MAX_RESULTS}`,
      params,
    );
    return { data: rows.map(({ type, id, title, note }) => ({ type, id, title, note })) };
  }
}
