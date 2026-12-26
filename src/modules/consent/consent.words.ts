/**
 * What people can be asked to agree to, and the words it starts with. The Atlas team writes its own over them.
 * `asked` false: nobody is asked until the Atlas team has read the words, made them its own and put them in use.
 */
import type { ConsentKind } from './consent.entity';

export interface ConsentDef { name: string; when: string; asked: boolean; title: string; body: string }

export const CONSENTS: Record<ConsentKind, ConsentDef> = {
  terms: {
    name: 'Terms and privacy',
    when: 'Everybody who signs in to a business, once, before they go on. Again when there is a new version.',
    asked: false,
    title: 'Terms and privacy',
    body: [
      'Atlas is used by your business to follow goods from the warehouse to the customer.',
      'What we keep about you: your name, email, phone number and job, when you sign in, and what you record or change in Atlas.',
      'Why: so your business can see who did what with its goods, and to keep your account safe.',
      'Who sees it: people in your business whose role allows it, and the Atlas team when they help your business.',
      'Your rights: you can ask to see what is kept about you, to have mistakes corrected, and to have what is no longer needed removed. Ask your administrator, or Atlas through them.',
      'Your part: keep your password to yourself, and record only what is true.',
    ].join('\n\n'),
  },
  location: {
    name: "Sharing a phone's position",
    when: 'A driver on a delivery link, for each link, and anybody who goes along with a load, once. Before the first position is sent.',
    asked: true,
    title: 'Before you share where you are',
    body: [
      'While you share, this phone sends its position to the business whose goods you carry.',
      'The people there who follow deliveries see it on a map. The person waiting for the goods can see where the delivery is and when it should arrive.',
      'It is used to follow this delivery: when it arrives, how long it stops and where, and whether it is on the planned road. If something looks unusual, this page asks you first. It is kept with the delivery.',
      'It is sent only while this page is open and sharing is on. You can turn it off at any time.',
    ].join('\n\n'),
  },
  bus_location: {
    name: "Sharing a bus driver's position",
    when: 'The driver of a bus with passengers, for each link. Before the first position is sent.',
    asked: true,
    title: 'Before you share where you are',
    body: [
      'While you share, this phone sends its position to the business whose bus you drive.',
      'The people there who follow the buses see it on a map. Everybody who is on this trip with a ticket, and whoever they pass their ticket on to, can see where the bus is and when it should arrive.',
      'It is used to follow this trip: where the bus is, when it arrives, and whether it stands still for long. The places are kept for 30 days.',
      'It is sent only while this page is open, sharing is on and the bus is on the way. You can turn it off at any time.',
    ].join('\n\n'),
  },
  ai: {
    name: 'Sending data to an AI service',
    when: 'Whoever connects an AI for a business, before the first key is saved.',
    asked: true,
    title: 'What goes to the AI service',
    body: [
      'Questions people ask, and the figures needed to answer them, are sent to the AI service you connect.',
      'That service handles them under its own terms, which your business agreed to when it made the account.',
      'Your data goes to it only when somebody in your business uses an AI feature. Besides that, Atlas asks it a tiny question without any data from time to time, to see that it still works. You can disconnect it at any time.',
    ].join('\n\n'),
  },
};
