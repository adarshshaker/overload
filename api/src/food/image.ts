import sharp from 'sharp';

import { AppError } from '../errors.js';

/**
 * Upload handling for label photos. The image lives only in memory for the length of the
 * request: it is never written to disk or the database, and sharp's operation cache is off so
 * no decoded pixels outlive the call.
 */
sharp.cache(false);

export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;
/**
 * Decoding stops before allocating pixels for anything larger: a few-KB PNG can declare
 * 50000 x 50000 pixels and expand to gigabytes. 25 MP covers every phone camera.
 */
export const MAX_INPUT_PIXELS = 25_000_000;
/** The model reads a label fine at this size; larger only costs tokens. */
export const MAX_OUTPUT_EDGE = 2048;

export type AcceptedImageType = 'jpeg' | 'png';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** ISO base media brands used by HEIC/HEIF files (ftyp box at offset 4). */
const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
]);

/** The real type from the file's first bytes. The client's Content-Type is ignored. */
export function sniffImageType(bytes: Buffer): AcceptedImageType | 'heif' | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    if (HEIF_BRANDS.has(bytes.toString('latin1', 8, 12))) return 'heif';
  }
  return null;
}

export function unsupportedImage(kind: 'heif' | null): AppError {
  return new AppError(
    415,
    'UNSUPPORTED_IMAGE_TYPE',
    kind === 'heif'
      ? 'HEIC/HEIF images are not accepted. Convert the photo to JPEG before uploading.'
      : 'Only JPEG and PNG images are accepted.',
  );
}

/**
 * Checks the type, then decodes and re-encodes as a baseline JPEG: applies the EXIF
 * orientation, drops every metadata block (EXIF including GPS, XMP, IPTC, ICC), and caps the
 * size. Re-encoding also means the model never sees the uploaded bytes themselves.
 */
export async function prepareLabelImage(bytes: Buffer): Promise<Buffer> {
  const kind = sniffImageType(bytes);
  if (kind !== 'jpeg' && kind !== 'png') throw unsupportedImage(kind);
  try {
    return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .resize({
        width: MAX_OUTPUT_EDGE,
        height: MAX_OUTPUT_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (/pixel limit/i.test(message)) {
      throw new AppError(
        413,
        'IMAGE_TOO_LARGE',
        `Image dimensions are too large (at most ${MAX_INPUT_PIXELS / 1_000_000} megapixels).`,
      );
    }
    throw new AppError(400, 'INVALID_IMAGE', 'The image could not be read.');
  }
}
