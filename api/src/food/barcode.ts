/**
 * Retail barcodes: EAN-8, UPC-A (12 digits) and EAN-13. All three use the GS1 mod-10 check
 * digit: from the rightmost data digit leftwards, weights alternate 3, 1, 3, ...
 */

export type BarcodeKind = 'EAN-8' | 'UPC-A' | 'EAN-13';

const KIND_BY_LENGTH = new Map<number, BarcodeKind>([
  [8, 'EAN-8'],
  [12, 'UPC-A'],
  [13, 'EAN-13'],
]);

/** The check digit for the data digits (every digit but the last). */
export function gs1CheckDigit(data: string): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const digit = data.charCodeAt(data.length - 1 - i) - 48;
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export type BarcodeCheck =
  | { ok: true; kind: BarcodeKind; /** The 13-digit form used as the cache key. */ gtin13: string }
  | { ok: false; reason: string };

export function validateBarcode(code: string): BarcodeCheck {
  if (!/^[0-9]+$/.test(code)) return { ok: false, reason: 'Barcode must be digits only' };
  const kind = KIND_BY_LENGTH.get(code.length);
  if (!kind)
    return { ok: false, reason: 'Barcode must be 8 (EAN-8), 12 (UPC-A) or 13 (EAN-13) digits' };
  const expected = gs1CheckDigit(code.slice(0, -1));
  if (Number(code.at(-1)) !== expected)
    return { ok: false, reason: 'Barcode check digit is wrong' };
  // A UPC-A is the EAN-13 with a leading zero, so both spellings share one cache entry.
  // EAN-8 has its own number space and stays as it is.
  return { ok: true, kind, gtin13: kind === 'UPC-A' ? `0${code}` : code };
}
