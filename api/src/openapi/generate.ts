import { ErrorResponseSchema, HealthResponseSchema } from '@overload/shared';
import { z } from 'zod';

import type { AnyRoute } from '../http/route.js';

/**
 * Builds the OpenAPI 3.1 document and docs/API.md from the route registry and the Zod schemas
 * in @overload/shared. Run `pnpm --filter @overload/api docs:api` after changing a route; a unit
 * test fails while the committed files are out of date.
 */

type JsonSchema = Record<string, unknown>;

function toJson(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const json = z.toJSONSchema(schema, { target: 'draft-2020-12', io, unrepresentable: 'any' });
  delete (json as { $schema?: unknown }).$schema;
  return json;
}

const openApiPath = (path: string) => path.replace(/:([A-Za-z]+)/g, '{$1}');

const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  204: 'No Content',
  400: 'Validation error or unknown field',
  401: 'Missing, invalid or expired access token (or credentials)',
  403: 'Wrong password',
  404: 'Not found, or owned by another user',
  409: 'Conflict',
  413: 'Request body or file too large',
  415: 'Unsupported file type',
  422: 'Unusable result (unreadable label, implausible values)',
  429: 'Rate limited',
  500: 'Internal error',
  502: 'Upstream service failed',
  503: 'Service unavailable or not configured',
  504: 'Upstream service timed out',
};

function statusText(status: number): string {
  return new Map(Object.entries(STATUS_TEXT)).get(String(status)) ?? '';
}

interface Param {
  name: string;
  in: 'path' | 'query';
  required: boolean;
  schema: JsonSchema;
  description?: string;
}

function parameters(schema: z.ZodType | undefined, where: 'path' | 'query'): Param[] {
  if (!schema) return [];
  const json = toJson(schema, 'input');
  const properties = new Map(Object.entries((json.properties ?? {}) as Record<string, JsonSchema>));
  const required = new Set((json.required ?? []) as string[]);
  return [...properties].map(([name, prop]) => {
    const param: Param = {
      name,
      in: where,
      required: where === 'path' || required.has(name),
      schema: prop,
    };
    if (typeof prop.description === 'string') param.description = prop.description;
    return param;
  });
}

function successStatus(route: AnyRoute): number {
  return route.status ?? (route.response === null && !route.streamed ? 204 : 200);
}

function statuses(route: AnyRoute): number[] {
  const success = successStatus(route);
  const errors = new Set([400, ...(route.auth ? [401] : []), ...(route.errors ?? []), 500]);
  if (route.path.startsWith('/auth/')) {
    errors.add(429);
    if (route.path === '/auth/login') errors.add(401);
  }
  return [success, ...[...errors].sort((a, b) => a - b)];
}

export function buildOpenApi(routes: AnyRoute[]): JsonSchema {
  const paths = new Map<string, Record<string, unknown>>();
  const error = toJson(ErrorResponseSchema, 'output');
  const add = (path: string, method: string, op: unknown) => {
    const entry = paths.get(path) ?? {};
    Object.defineProperty(entry, method, { value: op, enumerable: true });
    paths.set(path, entry);
  };

  add('/health', 'get', {
    tags: ['Health'],
    summary: 'Liveness',
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: toJson(HealthResponseSchema, 'output') } },
      },
    },
  });
  add('/ready', 'get', {
    tags: ['Health'],
    summary: 'Readiness: the database answers',
    responses: { 200: { description: 'Ready' }, 503: { description: 'Database unavailable' } },
  });

  for (const route of routes) {
    const responses: Record<string, unknown> = {};
    const [success = 200, ...errors] = statuses(route);
    responses[String(success)] = route.streamed
      ? {
          description: route.streamed.description,
          content: {
            [route.streamed.contentType]: { schema: { type: 'string', format: 'binary' } },
          },
        }
      : route.response === null
        ? { description: statusText(success) }
        : {
            description: statusText(success),
            content: { 'application/json': { schema: toJson(route.response, 'output') } },
          };
    for (const status of errors) {
      responses[String(status)] = {
        description: statusText(status),
        content: { 'application/json': { schema: error } },
      };
    }
    const op: Record<string, unknown> = {
      tags: [route.tag],
      summary: route.summary,
      operationId: `${route.method}${route.path.replace(/[/:-]+(\w)/g, (_m, c: string) => c.toUpperCase())}`,
      parameters: [...parameters(route.params, 'path'), ...parameters(route.query, 'query')],
      responses,
    };
    if (route.description !== undefined) op.description = route.description;
    if (route.auth) op.security = [{ bearerAuth: [] }];
    if (route.upload) {
      op.requestBody = {
        required: true,
        description: route.upload.description,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              additionalProperties: false,
              required: [route.upload.field],
              properties: { [route.upload.field]: { type: 'string', format: 'binary' } },
            },
          },
        },
      };
    } else if (route.body) {
      op.requestBody = {
        required: true,
        content: { 'application/json': { schema: toJson(route.body, 'input') } },
      };
    }
    add(openApiPath(route.path), route.method, op);
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Overload API',
      version: '0.0.0',
      description:
        'Weights are in lbs. Dates the user sees are local dates (YYYY-MM-DD); instants are ISO 8601 UTC. Every object rejects unknown fields.',
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
    paths: Object.fromEntries(paths),
  };
}

// ---------------------------------------------------------------------------
// Markdown: shapes rendered in a compact TypeScript-like notation.
// ---------------------------------------------------------------------------

const json = (value: unknown) => JSON.stringify(value);

function constraints(s: JsonSchema): string {
  const notes: string[] = [];
  const range = (min: unknown, max: unknown, unit = '') => {
    if (min !== undefined && max !== undefined) notes.push(`${json(min)}–${json(max)}${unit}`);
    else if (min !== undefined) notes.push(`≥ ${json(min)}${unit}`);
    else if (max !== undefined) notes.push(`≤ ${json(max)}${unit}`);
  };
  // z.number().int() emits the safe-integer bounds, which say nothing useful.
  const unbounded = (v: unknown) => v === Number.MAX_SAFE_INTEGER || v === Number.MIN_SAFE_INTEGER;
  const min = s.minimum ?? s.exclusiveMinimum;
  const max = s.maximum ?? s.exclusiveMaximum;
  range(unbounded(min) ? undefined : min, unbounded(max) ? undefined : max);
  range(s.minLength, s.maxLength, ' chars');
  range(s.minItems, s.maxItems, ' items');
  if (s.multipleOf !== undefined) notes.push(`step ${json(s.multipleOf)}`);
  if (typeof s.format === 'string') notes.push(s.format);
  else if (typeof s.pattern === 'string' && s.pattern.length <= 60) notes.push(`/${s.pattern}/`);
  if (s.default !== undefined) notes.push(`default ${JSON.stringify(s.default)}`);
  return notes.length > 0 ? ` /* ${notes.join(', ')} */` : '';
}

function render(s: JsonSchema, depth: number): string {
  const pad = '  '.repeat(depth);
  const flatten = (list: JsonSchema[]): JsonSchema[] =>
    list.flatMap((v) => {
      const inner = (v.anyOf ?? v.oneOf) as JsonSchema[] | undefined;
      return inner ? flatten(inner) : [v];
    });
  const raw = (s.anyOf ?? s.oneOf) as JsonSchema[] | undefined;
  const variants = raw ? flatten(raw) : undefined;
  if (variants) {
    const nonNull = variants.filter((v) => v.type !== 'null');
    const nullable = nonNull.length < variants.length ? ' | null' : '';
    if (nonNull.length === 1 && nonNull[0]) return `${render(nonNull[0], depth)}${nullable}`;
    return `${nonNull.map((v) => `\n${pad}  | ${render(v, depth + 1)}`).join('')}${nullable ? `\n${pad}  | null` : ''}`;
  }
  // A simple nullable is emitted as a type list, e.g. { type: ['string', 'null'] }.
  if (Array.isArray(s.type)) {
    return (s.type as string[]).map((type) => render({ ...s, type }, depth)).join(' | ');
  }
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  switch (s.type) {
    case 'object': {
      const props = Object.entries((s.properties ?? {}) as Record<string, JsonSchema>);
      if (props.length === 0) {
        return s.additionalProperties && typeof s.additionalProperties === 'object'
          ? `Record<string, ${render(s.additionalProperties as JsonSchema, depth)}>`
          : '{}';
      }
      const required = new Set((s.required ?? []) as string[]);
      const lines = props.map(([name, prop]) => {
        const doc = typeof prop.description === 'string' ? `${pad}  // ${prop.description}\n` : '';
        return `${doc}${pad}  ${name}${required.has(name) ? '' : '?'}: ${render(prop, depth + 1)};`;
      });
      return `{\n${lines.join('\n')}\n${pad}}`;
    }
    case 'array': {
      const item = render((s.items ?? {}) as JsonSchema, depth);
      return `Array<${item}>${constraints(s)}`;
    }
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'null':
      return `${s.type}${constraints(s)}`;
    default:
      return 'unknown';
  }
}

/** Text safe inside a Markdown table cell: backslashes first, then pipes, on one line. */
export function tableCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n\s*/g, ' ');
}

export function buildMarkdown(routes: AnyRoute[]): string {
  const out: string[] = [
    '# Overload API',
    '',
    '<!-- Generated from the route registry and the Zod schemas in packages/shared by',
    '     `pnpm --filter @overload/api docs:api`. Do not edit by hand. -->',
    '',
    'The machine-readable OpenAPI 3.1 document is [openapi.json](./openapi.json).',
    '',
    '- **Auth:** every endpoint except `/health`, `/ready` and `/auth/*` needs `Authorization: Bearer <accessToken>`. Access tokens last 15 minutes; refresh with `POST /auth/refresh`.',
    '- **Validation:** every body, query and path param is validated; unknown fields are rejected with `400 VALIDATION_ERROR`.',
    '- **Ownership:** anything that is missing or belongs to another user is `404 NOT_FOUND`.',
    '- **Lists** are cursor-paginated: pass `nextCursor` back as `cursor` until it is `null`.',
    '- **Units:** weights in lbs; `localDate` is `YYYY-MM-DD` in the user’s time zone; instants are ISO 8601 UTC.',
    '- **AI and consent:** the AI food endpoints (`POST /food/label-scan`, `POST /food/estimate`) do not need `healthDataAiConsent`: they send only the photo or description the user submits for that request. `healthDataAiConsent` covers sleep and recovery data, which no AI feature may use without it. It changes only through `PUT /profile`, never through sync.',
    '',
    '## Errors',
    '',
    'Every error has this body:',
    '',
    '```ts',
    render(toJson(ErrorResponseSchema, 'output'), 0),
    '```',
    '',
    '## Endpoints',
    '',
    '| Method | Path | Auth | Summary |',
    '| --- | --- | --- | --- |',
    '| GET | `/health` | no | Liveness |',
    '| GET | `/ready` | no | Readiness: the database answers |',
    ...routes.map(
      (r) =>
        `| ${r.method.toUpperCase()} | \`${r.path}\` | ${r.auth ? 'yes' : 'no'} | ${r.summary} |`,
    ),
    '',
  ];

  const tags = [...new Set(routes.map((r) => r.tag))];
  for (const tag of tags) {
    out.push(`## ${tag}`, '');
    for (const route of routes.filter((r) => r.tag === tag)) {
      out.push(`### ${route.method.toUpperCase()} ${route.path}`, '', route.summary + '.', '');
      if (route.description !== undefined) out.push(route.description, '');
      out.push(`Auth: ${route.auth ? 'bearer token' : 'none'}.`, '');
      const params = [...parameters(route.params, 'path'), ...parameters(route.query, 'query')];
      if (params.length > 0) {
        out.push('| Parameter | In | Required | Type |', '| --- | --- | --- | --- |');
        for (const p of params) {
          const type = tableCell(render(p.schema, 0));
          out.push(`| \`${p.name}\` | ${p.in} | ${p.required ? 'yes' : 'no'} | ${type} |`);
        }
        out.push('');
      }
      if (route.upload) {
        out.push(
          `Request body: \`multipart/form-data\` with one file in the \`${route.upload.field}\` field and no other fields. ${route.upload.description}`,
          '',
        );
      } else if (route.body)
        out.push('Request body:', '', '```ts', render(toJson(route.body, 'input'), 0), '```', '');
      const [success = 200, ...errors] = statuses(route);
      if (route.streamed) {
        out.push(
          `Response \`${success}\`: \`${route.streamed.contentType}\`. ${route.streamed.description}`,
          '',
        );
      } else if (route.response === null) {
        out.push(`Response: \`${success} ${statusText(success)}\`, no body.`, '');
      } else {
        out.push(
          `Response \`${success}\`:`,
          '',
          '```ts',
          render(toJson(route.response, 'output'), 0),
          '```',
          '',
        );
      }
      out.push(`Errors: ${errors.map((s) => `\`${s}\``).join(', ')}.`, '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}
