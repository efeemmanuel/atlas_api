import { StreamableFile } from '@nestjs/common';
import { dropMasked, hidePrivate, maskText, Secret, Sees } from './private-details';

const ME = 'me', LAGOS = 'lagos', KANO = 'kano';
const only = (...s: Secret[]): Sees => new Map(s.map((x) => [x, 'all'] as const));

describe('private details', () => {
  it('keeps enough to tell two people apart, and no more', () => {
    expect(maskText('+2348031000014')).toBe('••••14');
    expect(maskText('kemi@ezefoods.example.com')).toBe('k•••@•••');
    expect(maskText('CCL4')).toBe('••••');
  });

  it("hides customers' contacts and prices, but never a list's count", () => {
    const out: any = hidePrivate({ data: [{ id: 'o', number: 'ORD-1', subtotal: 500, total: 500, deliveryContactPhone: '+2348035551212', lines: [{ quantity: 2, unitPrice: 250, lineTotal: 500 }] }], total: 37 }, '/api/v1/orders?q=a', new Map(), ME);
    expect(out).toEqual({ data: [{ id: 'o', number: 'ORD-1', subtotal: null, total: null, deliveryContactPhone: '••••12', lines: [{ quantity: 2, unitPrice: null, lineTotal: null }] }], total: 37 });
  });

  it('knows staff from customers, by the route and by who a field is about', () => {
    const partner = { phone: '+2348035551212', email: 'ada@shop.example.com' };
    expect(hidePrivate(partner, '/api/v1/partners/1', only('staff'), ME)).toEqual({ phone: '••••12', email: 'a•••@•••' });
    expect(hidePrivate(partner, '/api/v1/partners/1', only('customers'), ME)).toEqual(partner);
    expect(hidePrivate({ phone: '+2348031000014', licenceNumber: 'LAG-12345' }, '/api/v1/drivers/1', only('customers'), ME)).toEqual({ phone: '••••14', licenceNumber: '••••45' });
    expect(hidePrivate({ items: [{ receiverPhone: '+2348035551212', driver: { phone: '+2348031000014' } }] }, '/api/v1/fleet-map', only('customers'), ME)).toEqual({ items: [{ receiverPhone: '+2348035551212', driver: { phone: '••••14' } }] });
  });

  it('follows the branches the permission covers', () => {
    const sees: Sees = new Map([['staff', [LAGOS]]]);
    const out: any = hidePrivate([{ branchId: LAGOS, phone: '+2348031000014' }, { branchId: KANO, phone: '+2348031000015' }], '/api/v1/drivers', sees, ME);
    expect(out.map((d: any) => d.phone)).toEqual(['+2348031000014', '••••15']);
  });

  it('leaves a person their own details, dates and files, and the business its own', () => {
    const when = new Date(), file = new StreamableFile(Buffer.from('x'));
    expect(hidePrivate({ id: ME, email: 'kemi@ezefoods.example.com', at: when }, '/api/v1/employees/me', new Map(), ME)).toEqual({ id: ME, email: 'kemi@ezefoods.example.com', at: when });
    expect(hidePrivate(file, '/api/v1/reports/stock', new Map(), ME)).toBe(file);
    const mine = { user: { email: 'kemi@ezefoods.example.com' } };
    expect(hidePrivate(mine, '/api/v1/auth/me', new Map(), ME)).toBe(mine);
  });

  it('hides what servicing cost and order value per branch', () => {
    expect(hidePrivate([{ workDone: 'Oil', cost: 9000 }], '/api/v1/vehicles/1/records', new Map(), ME)).toEqual([{ workDone: 'Oil', cost: null }]);
    expect(hidePrivate({ orders: { perBranch: [{ branchId: LAGOS, orders: 3, value: 900 }] } }, '/api/v1/dashboard', new Map(), ME)).toEqual({ orders: { perBranch: [{ branchId: LAGOS, orders: 3, value: null }] } });
  });

  it('never saves the dots a form sends back', () => {
    const body: any = { name: 'Mama Tee', phone: '••••12', email: 'new@shop.example.com', address: { contactPhone: '••••12' }, notes: '• rings twice' };
    dropMasked(body);
    expect(body).toEqual({ name: 'Mama Tee', email: 'new@shop.example.com', address: {}, notes: '• rings twice' });
  });
});
