import OpenAI, { APIConnectionTimeoutError, APIError, APIUserAbortError } from 'openai';

/**
 * The one place the API talks to a model provider. The key stays here, on the server; the app
 * never calls a provider. Routes depend on the AiProvider interface, so tests pass a fake.
 */

export interface AiRequest {
  /** For logs and metrics only. */
  kind: 'label_scan' | 'food_estimate';
  system: string;
  text: string;
  /** A re-encoded JPEG (never the uploaded bytes). */
  imageJpeg?: Buffer;
  /** A strict JSON schema the model's output must follow. */
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  signal: AbortSignal;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface AiResult {
  /** Parsed JSON from the model. Still untrusted: the caller validates it with Zod. */
  output: unknown;
  usage: AiUsage;
}

export interface AiProvider {
  readonly model: string;
  complete(request: AiRequest): Promise<AiResult>;
}

export type AiFailureKind = 'timeout' | 'unavailable' | 'refused' | 'malformed';

/**
 * What the provider said about a failed call: its HTTP status and machine-readable error code
 * (e.g. 401 invalid_api_key, 404 model_not_found, 429 insufficient_quota). Never its message
 * text, which could echo request content.
 */
export interface AiProviderDetail {
  status: number | null;
  code: string | null;
}

/** A provider failure, classified. Never carries prompt or output text. */
export class AiProviderError extends Error {
  constructor(
    readonly kind: AiFailureKind,
    readonly usage?: AiUsage,
    readonly detail?: AiProviderDetail,
  ) {
    super(`AI provider failure: ${kind}`);
    this.name = 'AiProviderError';
  }
}

const SAFE_CODE = /^[a-z0-9_.-]{1,64}$/i;

/** Enough for the small JSON objects we ask for, plus a reasoning model's thinking. */
const MAX_COMPLETION_TOKENS = 4_000;

export function createOpenAiProvider(options: {
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** For tests only: replaces the HTTP layer. */
  fetch?: typeof fetch;
}): AiProvider {
  // No SDK retries: a retry would double the wait past the timeout the caller promised.
  const client = new OpenAI({
    apiKey: options.apiKey,
    timeout: options.timeoutMs,
    maxRetries: 0,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    model: options.model,
    async complete(request) {
      const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
        { type: 'text', text: request.text },
      ];
      if (request.imageJpeg) {
        content.push({
          type: 'image_url',
          image_url: {
            url: `data:image/jpeg;base64,${request.imageJpeg.toString('base64')}`,
            detail: 'high',
          },
        });
      }
      let completion: OpenAI.Chat.Completions.ChatCompletion;
      try {
        completion = await client.chat.completions.create(
          {
            model: options.model,
            messages: [
              { role: 'system', content: request.system },
              { role: 'user', content },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: { name: request.schemaName, strict: true, schema: request.jsonSchema },
            },
            max_completion_tokens: MAX_COMPLETION_TOKENS,
            // Don't keep the request in the provider's stored-completions history.
            store: false,
          },
          { signal: request.signal },
        );
      } catch (err) {
        if (err instanceof APIConnectionTimeoutError || err instanceof APIUserAbortError) {
          throw new AiProviderError('timeout');
        }
        if (request.signal.aborted) throw new AiProviderError('timeout');
        if (err instanceof APIError) {
          const code = typeof err.code === 'string' && SAFE_CODE.test(err.code) ? err.code : null;
          throw new AiProviderError('unavailable', undefined, {
            status: typeof err.status === 'number' ? err.status : null,
            code,
          });
        }
        throw new AiProviderError('unavailable');
      }

      const usage: AiUsage = {
        inputTokens: completion.usage?.prompt_tokens ?? 0,
        outputTokens: completion.usage?.completion_tokens ?? 0,
      };
      const choice = completion.choices[0];
      if (!choice) throw new AiProviderError('malformed', usage);
      if (choice.message.refusal) throw new AiProviderError('refused', usage);
      if (choice.finish_reason !== 'stop' || typeof choice.message.content !== 'string') {
        throw new AiProviderError('malformed', usage);
      }
      try {
        return { output: JSON.parse(choice.message.content) as unknown, usage };
      } catch {
        throw new AiProviderError('malformed', usage);
      }
    },
  };
}
