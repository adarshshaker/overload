import { describe, expect, it } from 'vitest';

import { loadConfig } from './config.js';

const validEnv = {
  DATABASE_URL: 'postgres://overload:secret-password@localhost:5432/overload',
  CORS_ORIGINS: 'http://localhost:8081, https://app.example.com',
  // 32 bytes of 0x01, base64. Test-only value.
  JWT_SECRET: Buffer.alloc(32, 1).toString('base64'),
};

describe('loadConfig', () => {
  it('parses a valid environment and applies defaults', () => {
    const result = loadConfig(validEnv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config).toEqual({
      nodeEnv: 'development',
      port: 3000,
      logLevel: 'info',
      databaseUrl: validEnv.DATABASE_URL,
      corsOrigins: ['http://localhost:8081', 'https://app.example.com'],
      rateLimit: { windowMs: 900_000, max: 300 },
      trustProxy: false,
      jwt: {
        secret: new Uint8Array(Buffer.alloc(32, 1)),
        issuer: 'overload-api',
        audience: 'overload-app',
      },
      dbPoolMax: 10,
      authRateLimit: { windowMs: 900_000, ipMax: 30, emailMax: 5 },
    });
  });

  it('reports every missing required variable by name', () => {
    const result = loadConfig({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^DATABASE_URL is required/),
        expect.stringMatching(/^CORS_ORIGINS is required/),
        expect.stringMatching(/^JWT_SECRET is required/),
      ]),
    );
  });

  it('never includes variable values in error messages', () => {
    const result = loadConfig({
      DATABASE_URL: 'mysql://root:hunter2@db/overload',
      CORS_ORIGINS: 'https://ok.example.com/with-path',
      PORT: 'not-a-port',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const joined = result.errors.join('\n');
    expect(joined).toMatch(/DATABASE_URL/);
    expect(joined).toMatch(/CORS_ORIGINS/);
    expect(joined).toMatch(/PORT/);
    expect(joined).not.toContain('hunter2');
    expect(joined).not.toContain('with-path');
    expect(joined).not.toContain('not-a-port');
  });

  it('rejects an empty CORS allowlist', () => {
    const result = loadConfig({ ...validEnv, CORS_ORIGINS: ' , ' });
    expect(result.ok).toBe(false);
  });

  it('rejects CORS entries that are not bare origins', () => {
    for (const bad of ['https://app.example.com/', 'app.example.com', 'ftp://x.example.com']) {
      expect(loadConfig({ ...validEnv, CORS_ORIGINS: bad }).ok, bad).toBe(false);
    }
  });

  it('rejects a JWT_SECRET shorter than 32 bytes without echoing it', () => {
    const short = Buffer.alloc(16, 7).toString('base64');
    const result = loadConfig({ ...validEnv, JWT_SECRET: short });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toMatch(/JWT_SECRET must decode to at least 32 bytes/);
    expect(result.errors.join('\n')).not.toContain(short);
  });

  describe('TRUST_PROXY', () => {
    const trustProxy = (value?: string) => {
      const env = value === undefined ? validEnv : { ...validEnv, TRUST_PROXY: value };
      const result = loadConfig(env);
      return result.ok ? result.config.trustProxy : 'invalid';
    };

    it('defaults to false', () => {
      expect(trustProxy()).toBe(false);
    });

    it('accepts false, 0 and a hop count', () => {
      expect(trustProxy('false')).toBe(false);
      expect(trustProxy('0')).toBe(false);
      expect(trustProxy('1')).toBe(1);
    });

    it('rejects anything else', () => {
      expect(trustProxy('true')).toBe('invalid');
      expect(trustProxy('10.0.0.0/8')).toBe('invalid');
    });
  });
});
