/** Ready-made processes a business can start from. Only those whose features it has are offered. */
import { Moment, StepDef } from './process.entity';

const HOUR = 60;
const DAY = 24 * HOUR;
const step = (name: string, minutes: number | null, doneWhen: Moment | null = null, more: Partial<StepDef> = {}): StepDef => ({ name, help: null, minutes, doneWhen, needsCheck: false, shared: false, ...more });
const seen = { shared: true };

export interface Template {
  key: string;
  name: string;
  description: string;
  needs: string[];
  steps: StepDef[];
}

export const TEMPLATES: Template[] = [
  {
    key: 'goods_in_to_out', name: 'Goods in to goods out', description: 'The whole way of your goods: they come in, are counted, moved, ordered and sent out. At the end Atlas shows what is missing.', needs: ['inventory', 'transfers', 'orders'],
    steps: [
      step('Goods come in', DAY, null, { goods: 'in', help: 'Count everything that arrived, bought or made.' }),
      step('Count in the warehouse', 4 * HOUR, null, { goods: 'count' }),
      step('Move to another warehouse', DAY, null, { goods: 'move', help: 'Skip this step if the goods stay where they are.' }),
      step('Order from the customer', DAY, 'order_confirmed', seen),
      step('Goods go out', DAY, null, { ...seen, goods: 'out', help: 'Count what is loaded for each order.' }),
      step('Count what is left', 4 * HOUR, null, { goods: 'count' }),
    ],
  },
  {
    key: 'goods_in_to_customer', name: 'Goods in to the customer’s door', description: 'The whole way of your goods, and the delivery followed live until the customer has them.', needs: ['inventory', 'transfers', 'orders', 'shipments'],
    steps: [
      step('Goods come in', DAY, null, { goods: 'in', help: 'Count everything that arrived, bought or made.' }),
      step('Count in the warehouse', 4 * HOUR, null, { goods: 'count' }),
      step('Move to another warehouse', DAY, null, { goods: 'move', help: 'Skip this step if the goods stay where they are.' }),
      step('Order from the customer', DAY, 'order_confirmed', seen),
      step('Goods go out', DAY, null, { ...seen, goods: 'out', help: 'Count what is loaded for each order.' }),
      step('Delivered', DAY, 'goods_delivered', seen),
      step('Count what is left', 4 * HOUR, null, { goods: 'count' }),
    ],
  },
  {
    key: 'order_to_delivery', name: 'Order to delivery', description: 'From a confirmed order to goods in the customer’s hands.', needs: ['orders', 'shipments'],
    steps: [
      step('Order confirmed', HOUR, 'order_confirmed', seen),
      step('Pick and pack', 3 * HOUR, null, { ...seen, needsCheck: true, help: 'Count what was packed against the order.' }),
      step('Driver and vehicle assigned', HOUR, 'driver_assigned'),
      step('Goods leave', HOUR, 'goods_left', seen),
      step('Delivered', 4 * HOUR, 'goods_delivered', seen),
    ],
  },
  {
    key: 'dispatch_ride', name: 'Dispatch ride', description: 'A rider collects goods and drops them off.', needs: ['shipments'],
    steps: [
      step('Rider and bike assigned', 15, 'driver_assigned', seen),
      step('Collected', 45, 'goods_left', seen),
      step('Delivered', 90, 'goods_delivered', seen),
      step('Money handed in', 4 * HOUR, null, { needsCheck: true, help: 'Cash collected on delivery, counted by a second person.' }),
    ],
  },
  {
    key: 'make_and_ship', name: 'Production to delivery', description: 'Make goods, store them, then send them out.', needs: ['production', 'shipments'],
    steps: [
      step('Materials ready', DAY),
      step('Goods made', DAY, 'goods_made'),
      step('Quality check', 4 * HOUR, null, { needsCheck: true, help: 'Check samples before anything is stored.' }),
      step('Stored in the warehouse', 2 * HOUR),
      step('Trucks loaded and gone', DAY, 'goods_left', seen),
      step('Delivered', DAY, 'goods_delivered', seen),
    ],
  },
  {
    key: 'make_to_stock', name: 'Production to warehouse', description: 'Make goods and put them in the warehouse.', needs: ['production'],
    steps: [
      step('Materials ready', DAY),
      step('Goods made', DAY, 'goods_made'),
      step('Quality check', 4 * HOUR, null, { needsCheck: true, help: 'Check samples before anything is stored.' }),
      step('Stored in the warehouse', 2 * HOUR),
    ],
  },
  {
    key: 'restock', name: 'Restock from a supplier', description: 'Order goods from a supplier and add them to stock.', needs: ['inventory'],
    steps: [
      step('Price agreed', DAY),
      step('Order sent to the supplier', 4 * HOUR, null, { needsCheck: true, help: 'A second person agrees to the price before it is sent.' }),
      step('Supplier sends the goods', 3 * DAY),
      step('Goods counted and in stock', 4 * HOUR, 'goods_received'),
      step('Shelves arranged', 4 * HOUR),
    ],
  },
  {
    key: 'move_stock', name: 'Move stock between warehouses', description: 'Send goods from one of your warehouses to another.', needs: ['transfers'],
    steps: [step('Goods picked and counted', 2 * HOUR, null, { needsCheck: true }), step('Transfer leaves', HOUR, 'transfer_sent'), step('Transfer received', DAY, 'transfer_received')],
  },
  {
    key: 'complaint', name: 'Customer complaint', description: 'Look into a complaint and put it right.', needs: [],
    steps: [step('Complaint written down', 30, null, seen), step('Looked into', DAY, null, seen), step('Agreed what to do', 4 * HOUR, null, { needsCheck: true }), step('Put right', DAY, null, seen), step('Customer told', 2 * HOUR, null, seen)],
  },
];
