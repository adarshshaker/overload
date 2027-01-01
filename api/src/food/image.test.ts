import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { AppError } from '../errors.js';
import { MAX_INPUT_PIXELS, MAX_UPLOAD_BYTES, prepareLabelImage, sniffImageType } from './image.js';

function solid(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: { r: 240, g: 240, b: 240 } } });
}

/** A JPEG carrying EXIF with GPS coordinates and an identifying string. */
async function jpegWithExif(): Promise<Buffer> {
  return solid(64, 48)
    .withExif({
      IFD0: { Copyright: 'SECRET-OWNER-NAME', Make: 'TestPhone' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 26/1 46/1' },
    })
    .jpeg()
    .toBuffer();
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof AppError)) throw new Error(`expected an AppError, got ${String(err)}`);
  return err;
}

describe('sniffImageType', () => {
  it('detects JPEG and PNG from magic bytes', async () => {
    expect(sniffImageType(await solid(4, 4).jpeg().toBuffer())).toBe('jpeg');
    expect(sniffImageType(await solid(4, 4).png().toBuffer())).toBe('png');
  });

  it('identifies HEIC so it gets a specific error', () => {
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 0x18]),
      Buffer.from('ftypheic'),
      Buffer.alloc(16),
    ]);
    expect(sniffImageType(heic)).toBe('heif');
  });

  it('rejects everything else, whatever the file claims to be', async () => {
    expect(sniffImageType(await solid(4, 4).webp().toBuffer())).toBeNull();
    expect(sniffImageType(await solid(4, 4).gif().toBuffer())).toBeNull();
    expect(sniffImageType(Buffer.from('%PDF-1.7\n'))).toBeNull();
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe('prepareLabelImage', () => {
  it('re-encodes as JPEG and strips EXIF, including GPS', async () => {
    const input = await jpegWithExif();
    expect((await sharp(input).metadata()).exif).toBeDefined();
    expect(input.includes('SECRET-OWNER-NAME')).toBe(true);

    const output = await prepareLabelImage(input);
    const meta = await sharp(output).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(output.includes('SECRET-OWNER-NAME')).toBe(false);
    expect(output.includes('TestPhone')).toBe(false);
  });

  it('accepts PNG and outputs JPEG', async () => {
    const output = await prepareLabelImage(await solid(32, 32).png().toBuffer());
    expect(sniffImageType(output)).toBe('jpeg');
  });

  it('downsizes large photos to at most 2048 px on the long edge', async () => {
    const output = await prepareLabelImage(await solid(4000, 3000).jpeg().toBuffer());
    const meta = await sharp(output).metadata();
    expect([meta.width, meta.height]).toEqual([2048, 1536]);
  });

  it('refuses a small file that declares a huge image (decompression bomb)', async () => {
    // 6000 x 6000 = 36 MP of one color compresses to a few hundred KB of PNG.
    const bomb = await solid(6000, 6000).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(MAX_UPLOAD_BYTES);
    expect(6000 * 6000).toBeGreaterThan(MAX_INPUT_PIXELS);

    const err = await rejection(prepareLabelImage(bomb));
    expect(err.status).toBe(413);
    expect(err.code).toBe('IMAGE_TOO_LARGE');
  });

  it('rejects other types with 415, HEIC with its own message', async () => {
    const webp = await rejection(prepareLabelImage(await solid(4, 4).webp().toBuffer()));
    expect([webp.status, webp.code]).toEqual([415, 'UNSUPPORTED_IMAGE_TYPE']);
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 0x18]),
      Buffer.from('ftypheic'),
      Buffer.alloc(16),
    ]);
    expect((await rejection(prepareLabelImage(heic))).message).toMatch(/HEIC/);
  });

  it('rejects a file with JPEG magic bytes that is not a real image', async () => {
    const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 0x41)]);
    const err = await rejection(prepareLabelImage(fake));
    expect([err.status, err.code]).toEqual([400, 'INVALID_IMAGE']);
  });
});
