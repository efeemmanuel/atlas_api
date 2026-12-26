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
      'Atlas is used by your business to follow deliveries from pickup to the receiver.',
      'What we keep about you: your name, email, phone number and job, when you sign in, and what you record or change in Atlas.',
      'Why: so your business can see who did what with its goods, and to keep your account safe.',
      'Who sees it: people in your business whose role allows it, and the Atlas team when they help your business.',
      'Your rights: you can ask to see what is kept about you, to have mistakes corrected, and to have what is no longer needed removed. Ask your administrator, or Atlas through them.',
      'Your part: keep your password to yourself, and record only what is true.',
    ].join('\n\n'),
  },
  location: {
    name: "Sharing a phone's position",
    when: 'A rider on a delivery link, for each link, and anybody who goes along with a load, once. Before the first position is sent.',
    asked: true,
    title: 'Before you share where you are',
    body: [
      'While you share, this phone sends its position to the business whose goods you carry.',
      'The people there who follow deliveries see it on a map. The client whose goods they are, and the person waiting for them, can see where the delivery is and when it should arrive.',
      'It is used to follow this delivery: when it arrives, how long it stops and where, and whether it is on the planned road. If something looks unusual, this page asks you first. It is kept with the delivery.',
      'The business can look back at the way you went on a day, for 30 days. After that the way is deleted.',
      'Where you hand the goods over is remembered for that address, without your name, so the next delivery there is easier to find.',
      'It is sent only while this page is open and sharing is on. You can turn it off at any time.',
    ].join('\n\n'),
  },
  ai: {
    name: 'Sending data to an AI service',
    when: 'Whoever connects an AI for a business, before the first key is saved, or before the first question when Atlas provides the AI.',
    asked: true,
    title: 'What goes to the AI service',
    body: [
      'When somebody asks Atlas a question, these go to the AI service: the question as it was typed, the last few questions and answers of that conversation, and the figures needed to answer it. Those can hold names of clients, receivers and riders, delivery numbers, towns and amounts of money.',
      'Atlas never adds phone numbers, email addresses, street addresses or delivery codes. What somebody types into a question goes as it is.',
      'The AI service handles this under its own terms.',
      'None of this goes to it unless somebody asks a question. Besides that, Atlas may send it a tiny question without any data, to see that it works. It can be switched off at any time.',
    ].join('\n\n'),
  },
  orders: {
    name: 'Letting the AI read deliveries',
    when: 'Once for a business, before the AI reads its first list or message with deliveries.',
    asked: true,
    title: 'Before the AI reads your deliveries',
    body: [
      'When somebody pastes a list or a message and lets the AI read it, that text goes to the AI service exactly as it is. It usually holds names, phone numbers and addresses of receivers, what is sent, and amounts of money.',
      'So: leave out what is not needed for the delivery. Nothing else from Atlas goes with it.',
      'Atlas checks what comes back against the text, and nothing is saved before somebody has looked at it.',
      'The AI service handles the text under its own terms. Without this, Atlas reads lists by itself, with simpler rules.',
    ].join('\n\n'),
  },
  voice: {
    name: 'Turning speech into words',
    when: 'Whoever connects a speech service for a business, before the first key is saved, or before the first recording when Atlas provides it.',
    asked: true,
    title: 'Where a recording goes',
    body: [
      'When somebody presses the microphone, or chooses a voice note, that recording goes to the speech service, which sends back the words. A recording can hold the voices of people, and whatever they say: names, phone numbers, addresses.',
      'Atlas records only between the two presses on the microphone, for at most two minutes. It does not keep the recording, only the words once somebody sends or saves them.',
      'Choose a voice note of somebody else only when they know their messages are handled this way.',
      'The speech service handles the recording under its own terms. Atlas may also send it one second of silence, to see that it works. It can be switched off at any time.',
    ].join('\n\n'),
  },
};
