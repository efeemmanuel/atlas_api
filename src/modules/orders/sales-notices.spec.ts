/** Who hears about a sale, and what they are told. */
import { SalesNoticesService } from './sales-notices.service';

const SELLER = 'seller', OWNER = 'owner', CONTROL = 'control';
const setup = (rule = true, module = true) => {
  const told: { to: string[]; title: string; detail: string; href: string }[] = [];
  const db = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM orders o')) return [{ number: 'ORD-00007', branchId: 'b1', branch: 'Ikeja', customer: 'Bisi Stores', seller: 'Musa Sani', currency: 'NGN', total: 45000, lines: 2 }];
      return (params[1] === 'orders.hear' ? [SELLER, OWNER, CONTROL] : [SELLER, OWNER]).map((id) => ({ id, name: id }));
    },
  };
  const alerts = { isOn: async () => module, getRules: async () => ({ newSale: { enabled: rule } }) };
  const s = new SalesNoticesService(db as any, alerts as any, { tell: async (_t: string, to: string[], what: any) => { if (to.length) told.push({ to, ...what }); } } as any);
  return { told, sold: () => s.sold({ userId: SELLER, tenantId: 't', email: '' } as any, 'o1') };
};

describe('sales notices', () => {
  it('tells the others, and the amount only to those who may see prices', async () => {
    const { told, sold } = setup();
    await sold();
    expect(told.map((x) => x.to)).toEqual([[OWNER], [CONTROL]]); // never whoever made the sale
    expect(told[0]).toMatchObject({ title: 'Sale in Ikeja: ₦45,000, Bisi Stores', detail: 'ORD-00007, 2 products. Confirmed by Musa Sani', href: '/orders/o1' });
    expect(told[1].title).toBe('Sale in Ikeja: Bisi Stores');
  });

  it('stays quiet when the rule or notifications are off', async () => {
    for (const x of [setup(false), setup(true, false)]) { await x.sold(); expect(x.told).toEqual([]); }
  });
});
