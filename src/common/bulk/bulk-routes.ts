/** Small helpers shared by bulk controllers. */
import { StreamableFile } from '@nestjs/common';

export enum FileFormatParam {
  CSV = 'csv',
  XLSX = 'xlsx',
}

// Uploads bigger than this are refused before they reach our code (a 2,000-row file is far smaller).
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export const download = (file: { buffer: Buffer; type: string; name: string }) =>
  new StreamableFile(file.buffer, { type: file.type, disposition: `attachment; filename="${file.name}"` });
