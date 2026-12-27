/**
 * TrafficService: asks TomTom for the way along some places and how long it takes with traffic, and what a place is called. One key serves all of Atlas,
 * so everybody shares one daily number of questions. Null means no answer: whoever asked works with a guess.
 */
import { Injectable, Logger } from '@nestjs/common';
import { markOutside } from '../../common/database/retry';
import { ConfigService } from '@nestjs/config';

/** TomTom gives 2,500 answers a day for free; a few are left for tests. */
const DAILY = 2400;
/** After TomTom fails, leave it alone for this long. */
const REST_MS = 10 * 60_000;
const ROUTE_POINTS = 200;
const NAMES = 5000;

export type Point = [lat: number, lng: number];
export interface Way { legs: { minutes: number; km: number; trafficMinutes: number }[]; path: Point[] }

@Injectable()
export class TrafficService {
  private readonly logger = new Logger(TrafficService.name);
  private used = { day: '', count: 0 };
  private restUntil = 0;

  /** Names of places, by about a kilometre. */
  private readonly names = new Map<string, string | null>();

  constructor(private readonly config: ConfigService) {}

  /** The key, when there is a question left for today. */
  private take(): string | null {
    const key = this.config.get<string>('TOMTOM_API_KEY');
    const day = new Date().toISOString().slice(0, 10);
    if (this.used.day !== day) this.used = { day, count: 0 };
    if (!key || Date.now() < this.restUntil || this.used.count >= DAILY) return null;
    this.used.count++;
    return key;
  }

  /** The part of town and the town a place is in, such as "Ojota, Lagos". */
  async placeName(lat: number, lng: number): Promise<string | null> {
    const at = `${lat.toFixed(2)},${lng.toFixed(2)}`;
    if (this.names.has(at)) return this.names.get(at)!;
    const key = this.take();
    if (!key) return null;
    try {
      const res = (markOutside(), await fetch(`https://api.tomtom.com/search/2/reverseGeocode/${at}.json?${new URLSearchParams({ key })}`, { signal: AbortSignal.timeout(5_000) }));
      if (!res.ok) return null;
      const a = (await res.json()).addresses?.[0]?.address;
      const name = [...new Set([a?.municipalitySubdivision, a?.municipality].filter(Boolean))].join(', ') || null;
      if (this.names.size >= NAMES) this.names.clear();
      this.names.set(at, name);
      return name;
    } catch {
      return null; // a message without the name is fine
    }
  }

  /** `places` in the order they are visited, at least two. `leaveAt` in the past means now. */
  async along(places: Point[], vehicleType: string | null, leaveAt?: Date): Promise<Way | null> {
    const key = this.take();
    if (!key) return null;
    const mode = vehicleType === 'motorbike' ? 'motorcycle' : ['truck', 'tanker', 'trailer'].includes(vehicleType ?? '') ? 'truck' : 'car';
    const later: Record<string, string> = leaveAt && leaveAt.getTime() > Date.now() + 60_000 ? { departAt: leaveAt.toISOString().replace(/\.\d+Z$/, 'Z') } : {};
    const url = `https://api.tomtom.com/routing/1/calculateRoute/${places.map((p) => p.map((x) => Number(x.toFixed(6))).join(',')).join(':')}/json?${new URLSearchParams({ key, traffic: 'true', travelMode: mode, ...later })}`;
    try {
      const res = (markOutside(), await fetch(url, { signal: AbortSignal.timeout(10_000) }));
      // 400: no road between these places. Only this question has the problem.
      if (res.status === 400) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const route = (await res.json()).routes[0];
      const points: Point[] = route.legs.flatMap((l: any) => l.points.map((p: any) => [p.latitude, p.longitude]));
      const every = Math.ceil(points.length / ROUTE_POINTS);
      const part = (s: any) => ({ minutes: s.travelTimeInSeconds / 60, km: s.lengthInMeters / 1000, trafficMinutes: Math.round((s.trafficDelayInSeconds ?? 0) / 60) });
      const legs = places.length === 2 ? [part(route.summary)] : route.legs.map((l: any) => part(l.summary));
      if (legs.length !== places.length - 1) throw new Error('an answer with other stops');
      return { legs, path: points.filter((_, n) => n % every === 0 || n === points.length - 1) };
    } catch (e) {
      // Never the address: it holds the key.
      this.logger.warn(`TomTom gave no answer (${(e as Error).message}); guessing for ${REST_MS / 60_000} minutes.`);
      this.restUntil = Date.now() + REST_MS;
      return null;
    }
  }
}
