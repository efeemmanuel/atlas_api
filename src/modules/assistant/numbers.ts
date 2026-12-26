/**
 * The AI writes the words, Atlas works out the figures. This looks at every number in what the AI wrote and finds the ones that are in none of the
 * records it was shown (or in the question). A rounded number counts as found when it rounds from a real one: ₦77.3M from ₦77,257,000.
 */
const TIMES: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, bn: 1e9, b: 1e9, billion: 1e9 };
const NUMBER = /(\d[\d,]*(?:\.\d+)?)(?:\s*(thousand|million|billion|bn|k|m|b)(?![\p{L}\d]))?/giu;

interface Said { text: string; value: number; /** Half of the last digit that was written. */ room: number }

export function numbersIn(text: string): Said[] {
  return [...text.matchAll(NUMBER)].map(([all, digits, unit]) => {
    const plain = digits.replace(/,/g, ''), times = unit ? TIMES[unit.toLowerCase()] : 1;
    const decimals = plain.split('.')[1]?.length ?? 0;
    return { text: all.trim(), value: Number(plain) * times, room: decimals || times > 1 ? (times / 10 ** decimals) / 2 : 0.5 };
  });
}

export function inventedNumbers(answer: string, shown: string[]): string[] {
  const real = shown.flatMap((s) => numbersIn(s).map((n) => n.value));
  return numbersIn(answer).filter((n) => !real.some((r) => Math.abs(r - n.value) <= n.room + 1e-9)).map((n) => n.text);
}

/** The JSON in a model's reply, even when it is wrapped in ``` or a sentence. */
export function readJson(text: string): Record<string, any> | null {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const x = JSON.parse(text.slice(a, b + 1));
    return x && typeof x === 'object' && !Array.isArray(x) ? x : null;
  } catch {
    return null;
  }
}
