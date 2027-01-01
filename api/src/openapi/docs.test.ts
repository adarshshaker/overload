import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { DOCS_DIR, docRoutes, renderDocs } from './cli.js';
import { tableCell } from './generate.js';

describe('docs/API.md and docs/openapi.json', () => {
  const { openapi, markdown } = renderDocs();

  it('are up to date with the routes and schemas (run pnpm --filter @overload/api docs:api)', () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed paths under docs/.
    expect(readFileSync(`${DOCS_DIR}openapi.json`, 'utf8')).toBe(openapi);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed paths under docs/.
    expect(readFileSync(`${DOCS_DIR}API.md`, 'utf8')).toBe(markdown);
  });

  it('render every field with a real type (nullable type lists included)', () => {
    expect(markdown).not.toMatch(/: unknown;/);
    expect(markdown).toContain('nextCursor: string | null;');
  });

  it('list every endpoint', () => {
    const doc = JSON.parse(openapi) as { paths: Record<string, Record<string, unknown>> };
    for (const route of docRoutes()) {
      const path = route.path.replace(/:([A-Za-z]+)/g, '{$1}');
      const ops = new Map(Object.entries(new Map(Object.entries(doc.paths)).get(path) ?? {}));
      expect(ops.has(route.method), `${route.method} ${route.path}`).toBe(true);
      expect(markdown).toContain(`### ${route.method.toUpperCase()} ${route.path}\n`);
    }
  });
});

describe('tableCell', () => {
  it('escapes backslashes before pipes, and joins lines', () => {
    expect(tableCell('a | b')).toBe('a \\| b');
    expect(tableCell('ends with \\')).toBe('ends with \\\\');
    expect(tableCell('x\\|y')).toBe('x\\\\\\|y');
    expect(tableCell('one\n   two')).toBe('one two');
  });
});
