/**
 * Cleans text from outside sources (Open Food Facts, model output) before it is stored or
 * returned. It stays untrusted: clients render it as plain text only. This removes what could
 * mislead or break a display: control characters, bidi overrides and other invisible format
 * characters, runs of whitespace. It also caps the length (in code points, never splitting a
 * surrogate pair).
 */
// Cc (controls), Cf (format: zero-width, bidi overrides, BOM), Co (private use), Cs (lone surrogates).
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu;

export function cleanUntrustedText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.normalize('NFC').replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '') return null;
  const chars = Array.from(cleaned);
  return chars.length <= maxLength
    ? cleaned
    : `${chars
        .slice(0, maxLength - 1)
        .join('')
        .trimEnd()}…`;
}
