import { argon2, randomBytes, timingSafeEqual, type Argon2Parameters } from 'node:crypto';

/**
 * argon2id password hashing with Node's built-in implementation, stored in the standard PHC
 * string format: $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt>$<hash> (unpadded base64).
 * Parameters follow the OWASP minimum for argon2id: m=19 MiB, t=2, p=1.
 */
const PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const SALT_BYTES = 16;
const MAX_PASSWORD_LENGTH = 1024;

const PHC_RE =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{16,})\$([A-Za-z0-9+/]{16,})$/;

function b64(buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/, '');
}

function derive(params: Argon2Parameters): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', params, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw new RangeError('password length out of range');
  }
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive({ message: password, nonce: salt, ...PARAMS });
  const { memory, passes, parallelism } = PARAMS;
  return `$argon2id$v=19$m=${memory},t=${passes},p=${parallelism}$${b64(salt)}$${b64(hash)}`;
}

/** Constant-time check. Returns false (never throws) for malformed or foreign hashes. */
export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return false;
  const match = PHC_RE.exec(phc);
  if (!match) return false;
  const [, m, t, p, saltB64, hashB64] = match;
  const expected = Buffer.from(hashB64 ?? '', 'base64');
  const params: Argon2Parameters = {
    message: password,
    nonce: Buffer.from(saltB64 ?? '', 'base64'),
    memory: Number(m),
    passes: Number(t),
    parallelism: Number(p),
    tagLength: expected.length,
  };
  // Refuse parameters far outside what we issue, so a crafted hash can't exhaust memory.
  if (params.memory > 262_144 || params.passes > 10 || params.parallelism > 16) return false;
  if (expected.length < 16) return false;
  try {
    const actual = await derive(params);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
