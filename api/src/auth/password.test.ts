import { describe, expect, it } from 'vitest';

import { hashPassword, verifyPassword } from './password.js';

describe('password hashing', () => {
  it('produces an argon2id PHC string that verifies', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
  });

  it('rejects the wrong password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('Correct horse battery staple', hash)).toBe(false);
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([hashPassword('same'), hashPassword('same')]);
    expect(a).not.toBe(b);
  });

  it('returns false for malformed or disabled hashes instead of throwing', async () => {
    for (const bad of ['', 'plain', '$argon2i$v=19$m=1,t=1,p=1$abc$def', '$argon2id$disabled']) {
      expect(await verifyPassword('anything', bad)).toBe(false);
    }
  });

  it('refuses hashes with abusive cost parameters', async () => {
    const hash = await hashPassword('pw');
    const abusive = hash.replace('m=19456', 'm=9999999');
    expect(await verifyPassword('pw', abusive)).toBe(false);
  });

  it('rejects empty and oversized passwords', async () => {
    await expect(hashPassword('')).rejects.toThrow(RangeError);
    await expect(hashPassword('x'.repeat(1025))).rejects.toThrow(RangeError);
  });
});
