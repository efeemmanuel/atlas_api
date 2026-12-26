/** The ready messages Atlas starts with, and what can be filled in. {{#field}}...{{/field}} stays only when that field is known. */
import type { MessageTo } from './message.entity';

export const READY_FIELDS: { key: string; label: string; sample: string }[] = [
  { key: 'customer', label: 'Name of the client', sample: 'Kemi Stores' },
  { key: 'number', label: 'Delivery number', sample: 'SHP-00045' },
  { key: 'arrives', label: 'When it arrives, if known', sample: 'about 2:30 pm' },
  { key: 'vehicle', label: 'Plate of the vehicle', sample: 'KJA-482XB' },
  { key: 'driver', label: "Rider's first name", sample: 'Musa' },
  { key: 'destination', label: 'Where it goes', sample: '12 Market Road, Ikeja' },
  { key: 'business', label: 'Name of your business', sample: 'Adebayo Foods' },
  { key: 'businessPhone', label: "Your business's phone", sample: '+234 801 000 0000' },
];

export const READY: { key: string; audience: MessageTo; name: string; text: string }[] = [
  { key: 'late', audience: 'customer', name: 'Running late', text: 'Your delivery is running late. Sorry about that.{{#arrives}} We now expect it {{arrives}}.{{/arrives}}' },
  { key: 'soon', audience: 'customer', name: 'Arriving soon', text: 'Your delivery is on its way{{#arrives}} and should arrive {{arrives}}{{/arrives}}. Please make sure somebody is there to receive it.' },
  { key: 'here', audience: 'customer', name: 'The rider is there', text: 'The rider is at the address and is waiting to deliver. Please ask your customer to come and receive it.' },
  { key: 'trouble', audience: 'customer', name: 'Problem on the road', text: 'The vehicle with your delivery has a problem on the road. We are working on it and will tell you the new time.' },
  { key: 'call', audience: 'customer', name: 'Please call us', text: 'We need to speak with you about your delivery. Please call us{{#businessPhone}} on {{businessPhone}}{{/businessPhone}}.' },
  { key: 'check', audience: 'team', name: 'Check on this vehicle', text: 'Please check on {{vehicle}}. Call the rider{{#driver}}, {{driver}},{{/driver}} and tell me what you find.' },
  { key: 'coming', audience: 'team', name: 'Get ready to receive it', text: '{{vehicle}} is on its way{{#destination}} to {{destination}}{{/destination}}{{#arrives}} and should arrive {{arrives}}{{/arrives}}. Please be ready for it.' },
  { key: 'help', audience: 'team', name: 'It needs help', text: '{{vehicle}} needs help on the road. Please go there or send somebody.' },
  { key: 'take', audience: 'team', name: 'Take over from me', text: 'Please follow {{number}} from here until it is delivered.' },
];
