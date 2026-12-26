/** What customers read: the arrival as a range of times (an exact minute would be a promise nobody can keep) and the messages. */
import type { UpdateMoment } from '../settings/entities/organisation-settings.entity';

const FIVE = 5 * 60_000;

/** A range around the arrival: narrow close by and with traffic known, wide when it is only a guess. */
export function windowOf(arrivesAt: Date, source: 'traffic' | 'guess', now = new Date()) {
  const left = Math.max(0, arrivesAt.getTime() - now.getTime());
  const spread = source === 'traffic' ? Math.max(FIVE, left * 0.15) : Math.max(2 * FIVE, left * 0.3);
  const from = Math.max(now.getTime(), Math.floor((now.getTime() + left - spread) / FIVE) * FIVE);
  return { from: new Date(from), to: new Date(Math.ceil((now.getTime() + left + spread) / FIVE) * FIVE) };
}

export function clock(from: Date, to: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
  return `between ${f.format(from)} and ${f.format(to)}`;
}

export const dayWords = (day: string) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(day));

/** Where it is now. What nobody knows is left out; with other stops first there is no time to name. */
export function whereSentence(w: { place: string | null; km: number | null; when: string; otherStops: boolean }) {
  const far = w.km === null ? '' : w.km < 1 ? 'less than 1 km from you' : `about ${Math.round(w.km)} km from you`;
  const at = [w.place && `near ${w.place}`, far].filter(Boolean).join(', ');
  return `${at ? `It is ${at} now` : 'It is on the road'}${w.when && `, expected ${w.when}`}.${w.otherStops ? ' The driver has other stops too.' : ''}${at ? '' : ' See on the page where it is now.'}`;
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
