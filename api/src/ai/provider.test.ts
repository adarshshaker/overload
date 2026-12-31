import { describe, expect, it } from 'vitest';

import { AiProviderError, createOpenAiProvider, type AiRequest } from './provider.js';

/** A stand-in for the OpenAI HTTP API: records the request, answers with a fixed response. */
function stub(status: number, body: unknown) {
  const requests: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    // The SDK sends the JSON body as a string.
    const sent = typeof init?.body === 'string' ? init.body : '{}';
    requests.push({
      url,
      body: JSON.parse(sent) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

function completion(content: string | null, extra: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 0,
    model: 'test-model',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content, refusal: null },
        ...extra,
      },
    ],
    usage: { prompt_tokens: 700, completion_tokens: 50, total_tokens: 750 },
  };
}

const request = (): AiRequest => ({
  kind: 'label_scan',
  system: 'system prompt',
  text: 'Read the label.',
  imageJpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  schemaName: 'nutrition_label',
  jsonSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  signal: AbortSignal.timeout(5_000),
});

function provider(fetch: typeof globalThis.fetch) {
  return createOpenAiProvider({ apiKey: 'sk-test', model: 'test-model', timeoutMs: 5_000, fetch });
}

async function failure(promise: Promise<unknown>): Promise<AiProviderError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof AiProviderError))
    throw new Error(`expected AiProviderError, got ${String(err)}`);
  return err;
}

describe('createOpenAiProvider', () => {
  it('sends a strict json_schema request with the image as a data URL, and parses the output', async () => {
    const api = stub(200, completion('{"calories":230}'));
    const result = await provider(api.fetch).complete(request());
    expect(result).toEqual({
      output: { calories: 230 },
      usage: { inputTokens: 700, outputTokens: 50 },
    });

    const sent = api.requests[0];
    expect(sent?.url).toMatch(/\/chat\/completions$/);
    expect(sent?.headers.get('authorization')).toBe('Bearer sk-test');
    expect(sent?.body).toMatchObject({
      model: 'test-model',
      store: false,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'nutrition_label', strict: true },
      },
    });
    const messages = sent?.body.messages as { role: string; content: unknown }[];
    expect(messages[0]).toEqual({ role: 'system', content: 'system prompt' });
    expect(messages[1]?.content).toEqual([
      { type: 'text', text: 'Read the label.' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/2Q==', detail: 'high' } },
    ]);
  });

  it('classifies refusals, truncation and invalid JSON, keeping the token counts', async () => {
    const refusal = completion(null);
    (refusal.choices[0]?.message as { refusal: string | null }).refusal =
      'I cannot help with that.';
    const cases: [unknown, string][] = [
      [refusal, 'refused'],
      [completion('{"calories":', { finish_reason: 'length' }), 'malformed'],
      [completion('not json'), 'malformed'],
      [{ ...completion('{}'), choices: [] }, 'malformed'],
    ];
    for (const [body, kind] of cases) {
      const err = await failure(provider(stub(200, body).fetch).complete(request()));
      expect(err.kind).toBe(kind);
      expect(err.usage).toEqual({ inputTokens: 700, outputTokens: 50 });
    }
  });

  it('reports the provider status and error code, never its message', async () => {
    const api = stub(404, {
      error: {
        message: 'The model `test-model` does not exist or you do not have access to it.',
        type: 'invalid_request_error',
        code: 'model_not_found',
      },
    });
    const err = await failure(provider(api.fetch).complete(request()));
    expect(err.kind).toBe('unavailable');
    expect(err.detail).toEqual({ status: 404, code: 'model_not_found' });
    expect(JSON.stringify(err)).not.toContain('does not exist');
    expect(err.message).toBe('AI provider failure: unavailable');
  });

  it('turns an aborted request into a timeout', async () => {
    const api = stub(200, completion('{}'));
    const err = await failure(
      provider(api.fetch).complete({ ...request(), signal: AbortSignal.abort() }),
    );
    expect(err.kind).toBe('timeout');
  });
});
