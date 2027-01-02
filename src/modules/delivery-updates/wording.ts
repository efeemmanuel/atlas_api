/** What customers read: the arrival as a range of times (an exact minute would be a promise nobody can keep) and the messages. */
import type { UpdateMoment } from '../settings/entities/organisation-settings.entity';

const FIVE = 5 * 60_000;

/** A range around the arrival: narrow close by and with traffic known, wider when it is only a guess, for every door before it, and when the rider's phone is silent. */
export function windowOf(arrivesAt: Date, source: 'traffic' | 'guess', now = new Date(), { before = 0, heard = true }: { before?: number | null; heard?: boolean | null } = {}) {
  const left = Math.max(0, arrivesAt.getTime() - now.getTime());
  const spread = Math.max(heard === false ? 4 * FIVE : 0, (source === 'traffic' ? Math.max(FIVE, left * 0.15) : Math.max(2 * FIVE, left * 0.3)) + (before ?? 0) * 2 * 60_000);
  const from = Math.max(now.getTime(), Math.floor((now.getTime() + left - spread) / FIVE) * FIVE);
  return { from: new Date(from), to: new Date(Math.ceil((now.getTime() + left + spread) / FIVE) * FIVE) };
}

export function clock(from: Date, to: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
  return `between ${f.format(from)} and ${f.format(to)}`;
}

export const dayWords = (day: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(day));

/** Where it is now. What nobody knows is left out; with other stops first there is no time to name. */
export function whereSentence(w: { place: string | null; km: number | null; when: string; /** Deliveries that come first; null: nobody knows. */ before: number | null; /** Told to the client: who it goes to. */ goesTo?: string | null }) {
  const them = w.goesTo ?? 'you';
  const far = w.km === null ? '' : w.km < 1 ? `less than 1 km from ${them}` : `about ${Math.round(w.km)} km from ${them}`;
  const at = [w.place && `near ${w.place}`, far].filter(Boolean).join(', ');
  return `${at ? `It is ${at} now` : 'It is on the road'}${w.when && `, expected ${w.when}`}.${w.before === null ? ' The rider has other stops too.' : w.before ? ` ${w.before === 1 ? '1 other delivery comes' : `${w.before} other deliveries come`} first.` : ''}${at || w.before !== 0 ? '' : ' See on the page where it is now.'}`;
}

/** One sentence. `when` is already in words, or empty when nobody knows. */
export function sentence(moment: UpdateMoment, when: string) {
  switch (moment) {
    case 'ready':
      return `We plan to bring it${when && ` on ${when}`}. Will somebody be there to receive it? Please answer on the page.`;
    case 'on_the_way':
      return `It is on the way${when && `, expected ${when}`}.`;
    case 'delayed':
      return `It will be later than we said${when && `, now expected ${when}`}. Sorry about that.`;
    case 'nearby':
      return 'It is almost there. Please have someone ready to receive it.';
    case 'delivered':
      return 'It has been delivered. Thank you.';
    case 'failed':
      return 'We could not deliver it this time. Did the rider come? Please tell us on this page.';
  }
}

/** The same, to the client: about their own customer, who only hears it from them. */
export function clientSentence(moment: UpdateMoment, when: string, goesTo: string) {
  switch (moment) {
    case 'ready':
      return `We plan to bring it to ${goesTo}${when && ` on ${when}`}. Will somebody be there to receive it? Please ask them and answer on the page.`;
    case 'on_the_way':
      return `It is on the way to ${goesTo}${when && `, expected ${when}`}.`;
    case 'delayed':
      return `It will reach ${goesTo} later than we said${when && `, now expected ${when}`}. Sorry about that.`;
    case 'nearby':
      return `It is almost at ${goesTo}. Please ask them to be ready.`;
    case 'delivered':
      return `It has been delivered to ${goesTo}. Thank you.`;
    case 'failed':
      return `We could not deliver it to ${goesTo} this time. Did the rider come? Please ask them and tell us on this page.`;
  }
}
/** Added while it goes out, never kept with the message: the office reads what was sent, and may not read the code. */
export const codeSentence = (number: string, code: string) => `Code for ${number}: ${code}, share it with your customer. They say it to the rider when they have their goods.`;
