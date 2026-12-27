import { parseXlsx, writeXlsx } from './spreadsheet';
import { assertUnpacksSmall } from './unpacked';

describe('Excel files that unpack huge', () => {
  it('reads an ordinary one', async () => {
    const file = await writeXlsx(['name', 'phone'], [{ name: 'Musa Bello', phone: '08031234567' }]);
    expect(() => assertUnpacksSmall(file)).not.toThrow();
    expect((await parseXlsx(file)).rows).toEqual([{ name: 'Musa Bello', phone: '08031234567' }]);
  });

  it('stops at the limit, whatever size the file says it has', async () => {
    const file = await writeXlsx(['name'], Array.from({ length: 2000 }, () => ({ name: 'a'.repeat(500) })));
    for (let i = 0; i < file.length - 4; i++) if (file.readUInt32LE(i) === 0x02014b50) file.writeUInt32LE(1, i + 24); // "I am 1 byte"
    expect(() => assertUnpacksSmall(file, 100_000)).toThrow();
  });

  it('refuses what is no zip', () => expect(() => assertUnpacksSmall(Buffer.from('name,phone'))).toThrow());
});
