/**
 * Every message Atlas sends by itself, with the words it starts with. A business (or the Atlas team) can replace each with templates of its own.
 *
 *   by         who designs it: 'business' (the Atlas team's version of it is the standard for businesses without one), or 'atlas' only
 *   fields     what can be put in: {{name}}. `must` ones can't be left out: without the link, a password email is useless
 *   general    the one used when this one has no template of its own
 *
 * A new message that goes out gets a line here, and is sent with mail() or text() from mail.ts.
 */
import { Block, Design } from './design';

export type FieldType = 'text' | 'long' | 'html' | 'link';
export interface Field { key: string; label: string; sample: string; type?: FieldType; must?: boolean }
export interface Kind {
  key: string; by: 'business' | 'atlas'; channel: 'email' | 'sms'; area: string; name: string; when: string; to: string; general?: string; fields: Field[]; subject: string; blocks: Block[]; /** An SMS. */ text?: string;
}

/** Written by hand, for any day and any reason. */
export const FREE = 'free';

/** In every email, so a template can always use them. */
export const COMMON: Field[] = [
  { key: 'business', label: 'Name of the business', sample: 'Adebayo Dispatch' },
  { key: 'businessPhone', label: "The business's phone", sample: '+234 801 000 0000' },
  { key: 'businessEmail', label: "The business's email", sample: 'hello@business.example.com' },
];
const LOOK: Field[] = [{ key: 'logo', label: 'Logo', sample: '', type: 'html' }];

const f = (key: string, label: string, sample: string, type?: FieldType, must?: boolean): Field => ({ key, label, sample, type, must });
const link = (label: string) => f('link', label, 'https://atlas.example.com/open', 'link', true);
const table = (rows: [string, string][]) => `<table style="width:100%;border-collapse:collapse">${rows.map(([a, b]) => `<tr><td style="padding:6px 12px 6px 0">${a}</td><td style="padding:6px 0;text-align:right">${b}</td></tr>`).join('')}</table>`;
const BANK = 'Bank: Lagos Bank<br>Account name: Adebayo Dispatch<br>Account number: 0123456789<br>Reference: INV-00012';
const LINES = table([['Deliveries in March (24 × ₦50,000.00)', '₦1,200,000.00'], ['<strong>Total</strong>', '<strong>₦1,200,000.00</strong>']]);

const logo: Block = { type: 'logo' };
const h = (text: string): Block => ({ type: 'heading', text });
const p = (text: string): Block => ({ type: 'text', text });
const small = (text: string): Block => ({ type: 'text', text, small: true });
const button = (text: string): Block => ({ type: 'button', text, link: '{{link}}' });

const noticeFields = [f('name', 'Name of the person', 'Bisi Adeyemi'), f('title', 'What happened', 'Delivered without the code: DEL-00045'), f('detail', 'More about it', 'At the Ikeja office, by Friday.', 'long'), link('Link that opens it')];
const noticeBlocks = [logo, p('Hello {{name}},'), h('{{title}}'), p('{{detail}}'), button('Open it in Atlas')];
/** What people inside a business are told about, by the screen it opens. */
const TOPICS: { key: string; name: string; when: string; opens: RegExp }[] = [
  { key: 'notice.shipments', name: 'Deliveries', when: 'Somebody goes along with a delivery, or a delivery was closed without its code.', opens: /^\/(shipments|following|routes)/ },
  { key: 'notice.messages', name: 'Messages between colleagues', when: 'A colleague writes to somebody and also sends it by email.', opens: /^\/messages/ },
];
export const topicOf = (href: string) => TOPICS.find((t) => t.opens.test(href))?.key ?? 'notice';

const MOMENTS: { key: string; name: string; when: string; message: string; arrives: string; button?: string; small?: string }[] = [
  { key: 'ready', name: 'Are you ready?', when: 'The day before it comes: can somebody receive it?', message: 'We plan to bring it on Friday 14 March. Will somebody be there to receive it? Please answer on the page.', arrives: '', button: 'Answer', small: 'It takes one tap: yes, another day, or another address.' },
  { key: 'on_the_way', name: 'On the way', when: 'The goods left. For a client the message also has the delivery code.', message: 'It is on the way, expected between 2:00 pm and 2:30 pm.', arrives: 'between 2:00 pm and 2:30 pm' },
  { key: 'where_now', name: 'Where it is now', when: 'Every so many minutes on the road, when that is on in Settings.', message: 'It is near Ojota, Lagos, about 12 km from you now, expected between 2:00 pm and 2:30 pm.', arrives: 'between 2:00 pm and 2:30 pm', small: 'Too many messages? Stop them on the page above.' },
  { key: 'delayed', name: 'Later than expected', when: 'It arrives later than they were told.', message: 'It will be later than we said, now expected between 4:00 pm and 4:30 pm. Sorry about that.', arrives: 'between 4:00 pm and 4:30 pm' },
  { key: 'nearby', name: 'Almost there', when: 'The rider is close.', message: 'It is almost there. Please have someone ready to receive it.', arrives: 'between 2:10 pm and 2:20 pm' },
  { key: 'delivered', name: 'Delivered', when: 'The goods were handed over.', message: 'It has been delivered. Thank you.', arrives: '' },
  { key: 'failed', name: 'Could not deliver', when: 'The delivery failed.', message: 'We could not deliver it this time. Did the rider come? Please tell us on this page.', arrives: '' },
];
/** Who hears about a delivery is the business's choice: Settings. */
const TOLD = 'The client; the receiver when you tell receivers directly';
const updateFields = (m: (typeof MOMENTS)[number]) => [f('customer', 'Name of the client or receiver', 'Kemi Stores'), f('number', 'Delivery number', 'DEL-00045', 'text', true), f('message', 'What Atlas says', m.message), f('arrives', 'When it arrives, if known', m.arrives), link('Link to follow it')];

const billFields = [f('business', 'The business that pays', 'Adebayo Dispatch'), f('number', 'Invoice number', 'INV-00012', 'text', true), f('left', 'Left to pay', '₦150,000.00', 'text', true), f('total', 'Total', '₦150,000.00'), f('due', 'Due date', '14 March 2026'), f('lines', 'What is on the invoice', LINES, 'html'), f('bank', 'Bank account to pay into', BANK, 'html', true), f('instructions', 'How to pay', '', 'long'), link('Link to the invoice')];
const billEnd = [p('{{lines}}'), p('{{bank}}'), p('{{instructions}}'), button('Open the invoice'), small('Once you have paid, tell us there so we can check for it. If you already paid, thank you: you can ignore this message.')];

/** An invoice to a client. */
const salesFields = [f('customer', 'Name of the customer', 'Kemi Stores'), f('number', 'Invoice number', 'INV-00012', 'text', true), f('left', 'Left to pay', '₦1,200,000.00', 'text', true), f('total', 'Total', '₦1,200,000.00'), f('due', 'Due date', '14 March 2026'), f('lines', 'What is on the invoice', LINES, 'html'), f('bank', 'Bank account to pay into', BANK, 'html', true), f('instructions', 'How to pay', '', 'long'), f('note', 'Note on the invoice', 'Thank you for your order.', 'long'), f('contact', 'Who to ask', '+234 801 000 0000'), f('paid', 'Paid so far', '₦0.00'), f('link', 'Link to the invoice', 'https://atlas.example.com/open', 'link')];
const receiptFields = [f('customer', 'Name of the customer', 'Kemi Stores'), f('number', 'Invoice number', 'INV-00012', 'text', true), f('paid', 'What came in', '₦1,200,000.00', 'text', true), f('left', 'Left to pay', '₦0.00'), f('total', 'Total', '₦1,200,000.00'), f('due', 'Due date', '14 March 2026'), f('lines', 'What is on the invoice', LINES, 'html'), f('contact', 'How to reach the business', '+234 801 000 0000'), link('Link to the receipt')];
const smsFields = [f('customer', 'Name of the customer', 'Kemi Stores'), f('number', 'Invoice number', 'INV-00012', 'text', true), f('left', 'Left to pay', '₦15,000.00'), f('total', 'Total', '₦15,000.00'), f('paid', 'Paid so far', '₦15,000.00'), f('due', 'Due date', '14 March 2026'), link('Link to the invoice')];

export const KINDS: Kind[] = [
  // ---- customers
  { key: 'invoice', by: 'business', channel: 'email', area: 'Clients', name: 'Invoice', when: 'Somebody emails an invoice to a client.', to: 'The client', fields: salesFields,
    subject: 'Invoice {{number}} from {{business}}: {{left}}',
    blocks: [logo, p('Hello {{customer}},'), p('Here is invoice **{{number}}** from {{business}}. Please pay **{{left}}** by {{due}}.'), p('{{lines}}'), p('{{bank}}'), p('{{instructions}}'), p('{{note}}'), button('Open the invoice'), small('Questions? {{contact}}. Always check a changed bank account by phone before you pay.')] },
  { key: 'invoice.reminder', by: 'business', channel: 'email', area: 'Clients', name: 'Invoice reminder', when: 'Somebody reminds a client of an invoice.', to: 'The client', fields: salesFields,
    subject: 'Reminder: {{left}} for invoice {{number}} from {{business}}',
    blocks: [logo, p('Hello {{customer}},'), p('A friendly reminder that **{{left}}** is still to be paid on invoice **{{number}}** from {{business}}. The date to pay by is {{due}}.'), p('{{bank}}'), p('{{instructions}}'), button('Open the invoice'), small('Already paid? Thank you, you can ignore this message. Questions? {{contact}}.')] },
  { key: 'invoice.receipt', by: 'business', channel: 'email', area: 'Clients', name: 'Receipt', when: 'Money for an invoice came in, and somebody sends the receipt.', to: 'The client', fields: receiptFields,
    subject: 'Receipt for invoice {{number}} from {{business}}',
    blocks: [logo, p('Hello {{customer}},'), p('We received **{{paid}}** for invoice **{{number}}**. Thank you.'), p('{{lines}}'), button('Open the receipt'), small('Questions? {{contact}}.')] },
  { key: 'message.customer', by: 'business', channel: 'email', area: 'Clients', name: 'Message from your team', when: 'Somebody writes to a client from the live map.', to: 'The client',
    fields: [f('customer', 'Name of the client', 'Kemi Stores'), f('number', 'Delivery number, if it is about one', 'DEL-00045'), f('message', 'What was written', 'Your delivery is running late. We now expect it about 4:30 pm.', 'long', true), f('link', 'Link to follow the delivery', 'https://atlas.example.com/open', 'link')],
    subject: 'A message from {{business}}{{#number}} about {{number}}{{/number}}', blocks: [logo, p('Hello {{customer}},'), p('{{message}}'), { type: 'button', text: 'Follow your delivery', link: '{{link}}' }, small('{{business}} {{businessPhone}}')] },
  { key: 'driver.link', by: 'business', channel: 'email', area: 'Riders', name: 'Link for the rider', when: 'Somebody emails a delivery to whoever carries it.', to: 'The rider',
    fields: [f('driver', 'Name of the rider', 'Sani Umar'), f('number', 'Delivery number', 'DEL-00045', 'text', true), link('Link to the delivery')],
    subject: 'Delivery {{number}} for {{business}}', blocks: [logo, p('Hello {{driver}},'), p('You carry delivery **{{number}}** for {{business}}. Open it on your phone: it shows what to take and where it goes. Share your position there while you ride, and close it when the goods are handed over.'), button('Open the delivery'), small('Only for you: whoever has this link can close the delivery. Questions? {{business}} {{businessPhone}}')] },
  ...MOMENTS.map((m): Kind => ({ key: `update.${m.key}`, by: 'business', channel: 'email', area: 'Clients', name: `Delivery: ${m.name.toLowerCase()}`, when: m.when, to: TOLD, fields: updateFields(m),
    subject: 'Your delivery {{number}} from {{business}}', blocks: [logo, p('Hello {{customer}},'), h('Your delivery {{number}} from {{business}}'), p('{{message}}'), button(m.button ?? 'Follow your delivery'), small(m.small ?? 'Arrival times change with traffic. The page above always shows the latest.')] })),

  { key: 'client.code', by: 'business', channel: 'email', area: 'Clients', name: 'Delivery code', when: 'The rider asks for the code to be sent again.', to: 'The client', fields: [f('customer', 'Name of the client', 'Ngozi Shoes'), f('number', 'Delivery number', 'DEL-00045', 'text', true), f('code', 'The code', '4829', 'text', true)],
    subject: 'Code for {{number}}: {{code}}', blocks: [logo, p('Hello {{customer}},'), h('Code for {{number}}: {{code}}'), p('Share it with your customer now: the rider is there. They say it to the rider when they have their goods.'), small('{{business}} {{businessPhone}}')] },
  { key: 'client.no_code', by: 'business', channel: 'email', area: 'Clients', name: 'Delivered without the code', when: 'A delivery was closed without the code.', to: 'The client', fields: [f('customer', 'Name of the client', 'Ngozi Shoes'), f('number', 'Delivery number', 'DEL-00045', 'text', true), f('call', 'Number to call', '+234 801 000 0000', 'text', true)],
    subject: '{{number}} was handed over without its code', blocks: [logo, p('Hello {{customer}},'), p('**{{number}}** was marked as delivered without its code. Please ask your customer if they have their goods. If not, call {{call}}.'), small('{{business}} {{businessPhone}}')] },
  { key: 'client.sign_in', by: 'business', channel: 'email', area: 'Clients', name: 'Code to sign in', when: 'A client opens their page again and enters their phone number. By email when they have one, otherwise by SMS.', to: 'The client', fields: [f('customer', 'Name of the client', 'Ngozi Shoes'), f('code', 'The code', '482913', 'text', true), f('minutes', 'Minutes it works', '10')],
    subject: '{{code}} is your code for {{business}}', blocks: [logo, p('Hello {{customer}},'), p('Your code to open your deliveries:'), h('{{code}}'), p('It works for {{minutes}} minutes.'), small('Did you not ask for this? Then somebody else entered your phone number. Without the code they see nothing.')] },

  // ---- people in the business
  { key: 'invitation', by: 'business', channel: 'email', area: 'People', name: 'Invitation', when: 'Somebody is invited to work in Atlas.', to: 'The new person', fields: [f('name', 'Name of the person', 'Bisi Adeyemi'), f('days', 'Days the link works', '7'), link('Link to accept')],
    subject: "You're invited to join {{business}} on Atlas", blocks: [logo, p('Hello {{name}},'), p("You've been invited to join **{{business}}** on Atlas."), button('Accept the invitation'), small('The link expires in {{days}} days.')] },
  { key: 'sign_in_code', by: 'business', channel: 'email', area: 'People', name: 'Code to sign in', when: 'Somebody signs in on a phone or computer that is not remembered.', to: 'That person', fields: [f('name', 'Name of the person', 'Bisi Adeyemi'), f('code', 'The 6-digit code', '482913', 'text', true), f('minutes', 'Minutes the code works', '10')],
    subject: '{{code}} is your code to sign in', blocks: [logo, p('Hello {{name}},'), p('Your code to sign in is **{{code}}**.'), small("It works for {{minutes}} minutes. Never tell it to anybody, also not to somebody who says they are from Atlas. If you didn't sign in just now, somebody knows your password: choose a new one.")] },
  { key: 'password', by: 'business', channel: 'email', area: 'People', name: 'New password', when: 'Somebody forgot their password.', to: 'That person', fields: [f('name', 'Name of the person', 'Bisi Adeyemi'), f('minutes', 'Minutes the link works', '30'), link('Link to choose a new password')],
    subject: 'Reset your Atlas password', blocks: [logo, p('Hello {{name}},'), p('Someone asked to reset the password for this account.'), button('Choose a new password'), small("The link expires in {{minutes}} minutes. If it wasn't you, ignore this email.")] },
  { key: 'notice', by: 'business', channel: 'email', area: 'Notifications to your people', name: 'Any notification', when: 'Something needs somebody, and it has no template of its own below.', to: 'Whoever it is about', fields: noticeFields, subject: '{{title}}', blocks: noticeBlocks },
  { key: 'morning', by: 'business', channel: 'email', area: 'Notifications to your people', name: 'Morning message', when: 'Every morning, unless it is switched off.', to: 'The owners', fields: [f('name', 'Name of the person', 'Amaka Eze'), f('lines', 'What waits today', '<ul><li>12 deliveries for today</li><li>3 deliveries have no rider yet</li></ul>', 'html', true), link('Link to Ask Atlas')],
    subject: 'Your morning at {{business}}', blocks: [logo, p('Good morning {{name}},'), p('{{lines}}'), button('Ask Atlas something')] },
  { key: 'evening', by: 'business', channel: 'email', area: 'Notifications to your people', name: 'Evening summary', when: 'Every evening, when it is switched on.', to: 'The owners', fields: [f('name', 'Name of the person', 'Amaka Eze'), f('lines', 'How the day went', '<p><strong>Today</strong></p><ul><li>12 deliveries sent out</li><li>10 delivered</li></ul><p><strong>Waits for you</strong></p><ul><li>2 that failed</li></ul>', 'html', true), link('Link that opens Atlas')],
    subject: 'Your day at {{business}} in short', blocks: [logo, p('Good evening {{name}},'), p('{{lines}}'), button('Open Atlas')] },
  ...TOPICS.map((t): Kind => ({ key: t.key, by: 'business', channel: 'email', area: 'Notifications to your people', name: t.name, when: t.when, to: 'Whoever it is about', general: 'notice', fields: noticeFields, subject: '{{title}}', blocks: noticeBlocks })),

  // ---- by SMS
  ...MOMENTS.map((m): Kind => ({ key: `sms.${m.key}`, by: 'business', channel: 'sms', area: 'Clients', name: `Delivery: ${m.name.toLowerCase()}`, when: m.when, to: TOLD, fields: updateFields(m), subject: '', blocks: [], text: '{{business}}, delivery {{number}}: {{message}} {{link}}' })),
  { key: 'sms.message', by: 'business', channel: 'sms', area: 'Clients', name: 'Message from your team', when: 'Somebody writes to a client from the live map.', to: 'The client',
    fields: [f('number', 'Delivery number, if it is about one', 'DEL-00045'), f('message', 'What was written', 'Your delivery is running late. We now expect it about 4:30 pm.', 'long', true), f('link', 'Link to follow the delivery', 'https://atlas.example.com/open', 'link')],
    subject: '', blocks: [], text: '{{business}}{{#number}}, delivery {{number}}{{/number}}: {{message}}{{#link}} {{link}}{{/link}}' },
  { key: 'sms.driver_link', by: 'business', channel: 'sms', area: 'Riders', name: 'Link for the rider', when: 'Somebody texts a delivery to whoever carries it.', to: 'The rider',
    fields: [f('driver', 'Name of the rider', 'Sani Umar'), f('number', 'Delivery number', 'DEL-00045', 'text', true), link('Link to the delivery')], subject: '', blocks: [], text: '{{business}}: you carry delivery {{number}}. Open it here to check the goods, share your position and hand over: {{link}}' },
  { key: 'sms.code', by: 'business', channel: 'sms', area: 'Receivers', name: 'Delivery code', when: 'When you tell receivers directly: the rider is at the door and texts the receiver their code. It is also on their delivery page.', to: 'The receiver', fields: [f('number', 'Delivery number', 'DEL-00045'), f('code', 'The code', '4829', 'text', true)],
    subject: '', blocks: [], text: 'Your delivery code for {{number}} is {{code}}. Give it to the rider only when your goods are in front of you.' },
  { key: 'sms.client_code', by: 'business', channel: 'sms', area: 'Clients', name: 'Delivery code', when: 'The rider asks for the code to be sent again.', to: 'The client', fields: [f('number', 'Delivery number', 'DEL-00045'), f('code', 'The code', '4829', 'text', true), f('customer', 'Name of the client', 'Ngozi Shoes')],
    subject: '', blocks: [], text: 'Code for {{number}}: {{code}}, share it with your customer. The rider is there and needs it.' },
  { key: 'sms.client_no_code', by: 'business', channel: 'sms', area: 'Clients', name: 'Delivered without the code', when: 'A delivery was closed without the code.', to: 'The client', fields: [f('number', 'Delivery number', 'DEL-00045', 'text', true), f('call', 'Number to call', '+234 801 000 0000', 'text', true), f('customer', 'Name of the client', 'Ngozi Shoes')],
    subject: '', blocks: [], text: '{{business}}: {{number}} was marked as delivered without its code. Ask your customer if they have their goods. If not, call {{call}}.' },
  { key: 'sms.client_sign_in', by: 'business', channel: 'sms', area: 'Clients', name: 'Code to sign in', when: 'A client without an email opens their page again and enters their phone number.', to: 'The client', fields: [f('customer', 'Name of the client', 'Ngozi Shoes'), f('code', 'The code', '482913', 'text', true), f('minutes', 'Minutes it works', '10')],
    subject: '', blocks: [], text: '{{code}} is your code to open your deliveries with {{business}}. It works for {{minutes}} minutes.' },
  { key: 'sms.client_page', by: 'business', channel: 'sms', area: 'Clients', name: 'Page of the day', when: 'Somebody sends a client their page from their own WhatsApp.', to: 'The client',
    fields: [f('customer', 'Name of the client', 'Ngozi Shoes'), f('what', 'What you bring for them', 'your 5 deliveries'), f('code', 'What to do with the codes, when you ask for one', 'The delivery code is on that page: send it to your customer, who says it to the rider when they have their goods.'), link('Link to their page')],
    subject: '', blocks: [], text: 'Hello {{customer}}, {{business}} is taking care of {{what}} today. Follow it here: {{link}}{{#code}} {{code}}{{/code}}' },
  { key: 'sms.share', by: 'business', channel: 'sms', area: 'Clients', name: 'Link a client shares', when: 'A client presses "Share with my customer" on their page and sends it from their own WhatsApp.', to: "The client's own customer",
    fields: [f('customer', 'Name of the receiver', 'Kemi'), f('client', 'Name of the client', 'Ngozi Shoes'), f('code', 'The code, when you ask for one', '4829'), link('Link to follow it')],
    subject: '', blocks: [], text: 'Hello {{customer}}, your order from {{client}} is with {{business}}. Follow it here: {{link}}{{#code}} Your code is {{code}}: say it to the rider only when you have your goods.{{/code}}' },
  { key: 'sms.tracking', by: 'business', channel: 'sms', area: 'Receivers', name: 'Link to follow a delivery', when: 'Somebody sends a receiver their page from their own WhatsApp.', to: 'The receiver',
    fields: [f('customer', 'Name of the receiver', 'Kemi Ojo'), f('number', 'Delivery number', 'DEL-00045'), f('client', 'Who the goods come from', 'Ngozi Shoes'), f('pay', 'What to pay at the door', '₦23,000'), f('code', 'What to do with the code, when you ask for one', 'Your 4-digit code is on that page: say it to the rider only when you have your goods.'), link('Link to follow it')],
    subject: '', blocks: [], text: 'Hello {{customer}}, {{business}} is bringing your delivery{{#client}} from {{client}}{{/client}}. Follow it here: {{link}}{{#pay}} Please have {{pay}} ready.{{/pay}}{{#code}} {{code}}{{/code}}' },
  { key: 'sms.no_code', by: 'business', channel: 'sms', area: 'Receivers', name: 'Delivered without the code', when: 'A delivery was closed without the code.', to: 'The receiver', fields: [f('number', 'Delivery number', 'DEL-00045', 'text', true), f('call', 'Number to call', '+234 801 000 0000', 'text', true)],
    subject: '', blocks: [], text: '{{business}}: {{number}} was marked as delivered to you without your code. If you do not have your goods, call {{call}}.' },
  { key: 'sms.invoice', by: 'business', channel: 'sms', area: 'Clients', name: 'Invoice', when: 'Somebody texts an invoice to a client, or sends it from their own WhatsApp.', to: 'The client', fields: smsFields, subject: '', blocks: [], text: '{{business}}: invoice {{number}}, {{left}} to pay by {{due}}. See it and how to pay: {{link}}' },
  { key: 'sms.invoice_reminder', by: 'business', channel: 'sms', area: 'Clients', name: 'Invoice reminder', when: 'Somebody reminds a client of an invoice.', to: 'The client', fields: smsFields, subject: '', blocks: [], text: '{{business}}: a reminder that {{left}} is still to be paid on invoice {{number}}, by {{due}}. See it and how to pay: {{link}}' },
  { key: 'sms.receipt', by: 'business', channel: 'sms', area: 'Clients', name: 'Receipt', when: 'Money for an invoice came in, and somebody sends the receipt.', to: 'The client', fields: smsFields, subject: '', blocks: [], text: '{{business}}: we received {{paid}} for invoice {{number}}. Thank you. Your receipt: {{link}}' },

  // ---- from Atlas to businesses
  { key: 'atlas.invitation', by: 'atlas', channel: 'email', area: 'To businesses', name: 'Welcome a new business', when: 'The Atlas team invites somebody into a business.', to: 'The new administrator', fields: [f('name', 'Name of the person', 'Amaka Eze'), f('business', 'Their business', 'Adebayo Dispatch'), f('days', 'Days the link works', '7'), link('Link to accept')],
    subject: "You're invited to join {{business}} on Atlas", blocks: [logo, p('Hello {{name}},'), p("You've been invited to join **{{business}}** on Atlas."), button('Accept the invitation'), small('The link expires in {{days}} days.')] },
  { key: 'atlas.code', by: 'atlas', channel: 'email', area: 'To businesses', name: 'Sign-up code', when: 'A company signs up by itself.', to: 'Whoever signs up', fields: [f('name', 'Name of the person', 'Amaka Eze'), f('code', 'The 6-digit code', '482913', 'text', true), f('minutes', 'Minutes the code works', '10')],
    subject: '{{code}} is your Atlas code', blocks: [logo, p('Hello {{name}},'), p('Your code is **{{code}}**. Type it on the page where you signed up.'), small("It works for {{minutes}} minutes. Nobody from Atlas will ever ask you for it. If it wasn't you, ignore this email.")] },
  { key: 'atlas.have_account', by: 'atlas', channel: 'email', area: 'To businesses', name: 'Sign-up with a known email', when: 'Somebody signs up with an email that already has an account.', to: 'The owner of that email', fields: [f('name', 'Name that was typed', 'Amaka Eze'), link('Link to sign in')],
    subject: 'You already have an Atlas account', blocks: [logo, p('Someone just tried to sign up with this email, but it already has an Atlas account. Sign in instead. On that page you can also choose a new password.'), button('Sign in'), small("If it wasn't you, ignore this email. Nothing has changed.")] },
  { key: 'atlas.approved', by: 'atlas', channel: 'email', area: 'To businesses', name: 'Sign-up approved', when: 'The Atlas team says yes to a company that signed up by itself.', to: 'Whoever signed up', fields: [f('name', 'Name of the person', 'Amaka Eze'), f('business', 'Their business', 'Adebayo Dispatch'), link('Link to sign in')],
    subject: '{{business}} is ready on Atlas', blocks: [logo, p('Hello {{name}},'), p('**{{business}}** is ready. Sign in with your email and the password you chose.'), button('Sign in')] },
  { key: 'atlas.invoice', by: 'atlas', channel: 'email', area: 'Billing', name: 'New invoice', when: 'An invoice is made or sent again.', to: 'Whoever gets the bills', fields: billFields, subject: 'Invoice {{number}} from {{atlas}}: {{left}}', blocks: [logo, p('Here is invoice **{{number}}** for {{business}}. Please pay **{{left}}** by {{due}}.'), ...billEnd] },
  { key: 'atlas.before', by: 'atlas', channel: 'email', area: 'Billing', name: 'Reminder before the due date', when: 'An invoice is due soon.', to: 'Whoever gets the bills', fields: billFields, subject: '{{number}} is due on {{due}}', blocks: [logo, p('Invoice **{{number}}** for {{business}} is due on {{due}}. **{{left}}** is left to pay.'), ...billEnd] },
  { key: 'atlas.overdue', by: 'atlas', channel: 'email', area: 'Billing', name: 'Past its due date', when: 'An invoice is late.', to: 'Whoever gets the bills', fields: billFields, subject: '{{number}} is past its due date', blocks: [logo, p('Invoice **{{number}}** for {{business}} was due on {{due}}. **{{left}}** is still to be paid.'), ...billEnd] },
  { key: 'atlas.support', by: 'atlas', channel: 'email', area: 'To businesses', name: 'Support reply', when: 'Atlas answers a support request.', to: 'Whoever asked', fields: [f('business', 'Their business', 'Adebayo Dispatch'), f('number', 'Request number', 'SUP-00007'), f('about', 'What it is about', 'Delivery page shows an error'), f('reply', 'The answer', 'This is fixed now. Please refresh the page.', 'long', true), link('Link to the conversation')],
    subject: '{{number}}: Atlas replied', blocks: [logo, p('About: {{about}}'), p('{{reply}}'), button('Open the conversation')] },
  { key: 'atlas.notice', by: 'atlas', channel: 'email', area: 'To the Atlas team', name: 'Notification', when: 'News for people who run Atlas.', to: 'Whoever it is about', fields: noticeFields, subject: '{{title}}', blocks: noticeBlocks },
];

/** Has to be replaced before a message of one's own can be saved. */
export const TO_WRITE = ['Write your news here', 'Write your message here.'];

const free = (atlas: boolean): Kind => ({
  key: FREE, by: atlas ? 'atlas' : 'business', channel: 'email', area: 'Your own', name: 'Your own message', when: 'Sent by hand, or on a day you choose.', to: atlas ? 'The businesses you choose' : 'The clients or colleagues you choose',
  fields: atlas ? [f('name', 'Name of the person', 'Amaka Eze'), f('business', 'Their business', 'Adebayo Dispatch')] : [f('name', 'Name of the person or client', 'Kemi Stores')],
  subject: 'News from {{sender}}', blocks: [logo, h(TO_WRITE[0]), p('Hello {{name}},'), p(TO_WRITE[1]), small('{{sender}}')],
});

export function kindOf(key: string, atlas: boolean): Kind | undefined {
  if (key === FREE) {
    const k = free(atlas);
    const sender = atlas ? 'atlas' : 'business';
    return JSON.parse(JSON.stringify(k).replaceAll('{{sender}}', `{{${sender}}}`));
  }
  const k = KINDS.find((x) => x.key === key);
  return k && (atlas || k.by === 'business') ? k : undefined;
}

/** Everything a template of this kind may use. */
export const fieldsOf = (k: Kind): Field[] => [
  ...k.fields,
  ...(k.by === 'atlas' ? [f('atlas', 'Name of Atlas', 'Atlas'), f('atlasPhone', 'Phone of Atlas', '+234 801 000 0000'), f('atlasEmail', 'Email of Atlas', 'hello@atlas.example.com')] : COMMON),
  ...(k.channel === 'email' ? LOOK : []),
];

export const standardDesign = (k: Kind): Design => ({ page: '#f2f4f7', card: '#ffffff', ink: '#101828', accent: null, font: 'Arial', blocks: k.blocks });
