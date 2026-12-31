import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { createRoutes } from '../app.js';
import { loadConfig } from '../config.js';
import { buildMarkdown, buildOpenApi } from './generate.js';

export const DOCS_DIR = fileURLToPath(new URL('../../../docs/', import.meta.url));

/** Routes for documentation only: placeholder config, a pool that never connects. */
export function docRoutes() {
  const result = loadConfig({
    DATABASE_URL: 'postgres://docs@localhost/docs',
    CORS_ORIGINS: 'http://localhost',
    JWT_SECRET: Buffer.alloc(32).toString('base64'),
  });
  if (!result.ok) throw new Error(result.errors.join('; '));
  return createRoutes(result.config, new pg.Pool());
}

export function renderDocs(): { openapi: string; markdown: string } {
  const routes = docRoutes();
  return {
    openapi: `${JSON.stringify(buildOpenApi(routes), null, 2)}\n`,
    markdown: buildMarkdown(routes),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { openapi, markdown } = renderDocs();
  const check = process.argv.includes('--check');
  const files = [
    [`${DOCS_DIR}openapi.json`, openapi],
    [`${DOCS_DIR}API.md`, markdown],
  ] as const;
  for (const [path, content] of files) {
    if (check) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed paths under docs/.
      if (readFileSync(path, 'utf8') !== content) {
        process.stderr.write(`${path} is out of date. Run pnpm --filter @overload/api docs:api\n`);
        process.exit(1);
      }
    } else {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed paths under docs/.
      writeFileSync(path, content);
      process.stdout.write(`wrote ${path}\n`);
    }
  }
}
