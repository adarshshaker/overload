import { describe, expect, it } from 'vitest';

import { gs1CheckDigit, validateBarcode } from './barcode.js';

describe('gs1CheckDigit', () => {
  it('computes the mod-10 check digit by hand-worked examples', () => {
    // EAN-13 400638133393: from the left, odd positions x1, even positions x3:
    // (4+0+3+1+3+9) + 3x(0+6+8+3+3+3) = 20 + 69 = 89 -> 10 - 9 = 1 (published: 4006381333931).
    expect(gs1CheckDigit('400638133393')).toBe(1);
    // UPC-A 03600029145: 3x(0+6+0+2+1+5) + (3+0+0+9+4) = 42 + 16 = 58 -> 2.
    expect(gs1CheckDigit('03600029145')).toBe(2);
    // EAN-8 9638507: 3x(9+3+5+7) + (6+8+0) = 72 + 14 = 86 -> 4.
    expect(gs1CheckDigit('9638507')).toBe(4);
    // Sum divisible by 10 -> check digit 0, not 10.
    expect(gs1CheckDigit('0000000')).toBe(0);
  });
});

describe('validateBarcode', () => {
  it('accepts valid EAN-13, UPC-A and EAN-8 codes', () => {
    expect(validateBarcode('4006381333931')).toEqual({
      ok: true,
      kind: 'EAN-13',
      gtin13: '4006381333931',
    });
    expect(validateBarcode('036000291452')).toEqual({
      ok: true,
      kind: 'UPC-A',
      gtin13: '0036000291452',
    });
    expect(validateBarcode('96385074')).toEqual({ ok: true, kind: 'EAN-8', gtin13: '96385074' });
  });

  it('rejects a wrong check digit', () => {
    expect(validateBarcode('4006381333932')).toMatchObject({ ok: false });
    expect(validateBarcode('036000291453')).toMatchObject({ ok: false });
    expect(validateBarcode('96385075')).toMatchObject({ ok: false });
  });

  it('rejects other lengths and non-digits', () => {
    for (const code of [
      '',
      '1234567',
      '12345678901',
      '12345678901234',
      '40063813339a1',
      ' 96385074',
    ]) {
      expect(validateBarcode(code), code).toMatchObject({ ok: false });
    }
  });
});
