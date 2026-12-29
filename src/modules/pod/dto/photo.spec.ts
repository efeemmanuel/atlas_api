import { isRealJpeg } from './pod.dto';

describe('A photo of the place', () => {
  const url = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
  const jpg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 6, 7), Buffer.from([0xff, 0xd9])]);

  it('takes a whole picture', () => expect(isRealJpeg(url(jpg(4096)))).toBe(true));

  it('refuses a few bytes that only start like one, a cut-off one, and other files', () => {
    expect(isRealJpeg('data:image/jpeg;base64,/9j/4AAQSkZJRg==')).toBe(false);
    expect(isRealJpeg(url(jpg(1000)))).toBe(false);
    expect(isRealJpeg(url(jpg(4096).subarray(0, 4000)))).toBe(false);
    expect(isRealJpeg(url(Buffer.alloc(4096, 1)))).toBe(false);
    expect(isRealJpeg(42)).toBe(false);
  });
});
