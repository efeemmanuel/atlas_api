/**
 * An Excel file is a zip: under 1 MB can unpack to gigabytes and stop the server. This unpacks each part up to a limit and throws the result away,
 * before anything else reads it. The sizes written in the file aren't believed.
 */
import { inflateRawSync } from 'zlib';

const MOST = 60 * 1024 * 1024;
const LIST_END = 0x06054b50, LIST_PART = 0x02014b50;

export function assertUnpacksSmall(b: Buffer, most = MOST) {
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== LIST_END) end--;
  if (end < 0) throw new Error('Not a zip file');
  let left = most;
  for (let i = 0, at = b.readUInt32LE(end + 16); i < b.readUInt16LE(end + 10); i++) {
    if (b.readUInt32LE(at) !== LIST_PART) throw new Error('Broken zip file');
    const packed = b.readUInt32LE(at + 20), start = b.readUInt32LE(at + 42);
    if (b.readUInt16LE(at + 10) === 8) {
      const from = start + 30 + b.readUInt16LE(start + 26) + b.readUInt16LE(start + 28);
      left -= inflateRawSync(b.subarray(from, from + packed), { maxOutputLength: Math.max(1, left) }).length; // throws when there is more
    } else left -= packed;
    if (left < 0) throw new Error('Too much in this file');
    at += 46 + b.readUInt16LE(at + 28) + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
}
