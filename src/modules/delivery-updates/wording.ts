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

/** One sentence. `when` is already in words, or empty when nobody knows. */
export function sentence(moment: UpdateMoment, when: string) {
  switch (moment) {
    case 'on_the_way':
      return `It is on the way${when && `, expected ${when}`}.`;
    case 'delayed':
      return `It will be later than we said${when && `, now expected ${when}`}. Sorry about that.`;
    case 'nearby':
      return 'It is almost there. Please have someone ready to receive it.';
    case 'delivered':
      return 'It has been delivered. Thank you.';
    case 'failed':
      return "We could not deliver it this time. We'll contact you about what happens next.";
  }
}

const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function email(d: { name: string; number: string; business: string; text: string; url: string }) {
  return `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#101828;max-width:520px">
<p>Hello ${html(d.name)},</p><p><strong>Your delivery ${html(d.number)} from ${html(d.business)}</strong><br>${html(d.text)}</p>
<p><a href="${html(d.url)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#101828;color:#ffffff;text-decoration:none">Follow your delivery</a></p>
<p style="color:#667085;font-size:13px">Arrival times change with traffic. The page above always shows the latest.</p></div>`;
}
