/**
 * Pluggable LLM provider — single interface, three thin fetch wrappers.
 * Selected at runtime via `LLM_PROVIDER` env (anthropic | openai | bedrock).
 *
 * Hard cap maxTokens=4096 in factory to keep costs predictable.
 * No SDK dependencies; native fetch only. < 200 LOC anchor preserved.
 */

import { WebMCPError } from './errors.js';

export interface LlmCompleteOpts {
  system: string;
  user: string;
  /** Hard-capped at 4096 by getLlmProvider(); set lower for cost control. */
  maxTokens?: number;
  /** 0..1; defaults to 0.2 for deterministic structured outputs. */
  temperature?: number;
}

export interface LlmProvider {
  readonly id: 'anthropic' | 'openai' | 'bedrock';
  complete(opts: LlmCompleteOpts): Promise<string>;
}

const MAX_TOKENS_HARD_CAP = 4096;

class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  constructor(
    private readonly apiKey: string,
    private readonly model = process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5',
    private readonly baseUrl = process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
  ) {}
  async complete(o: LlmCompleteOpts): Promise<string> {
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: Math.min(o.maxTokens ?? MAX_TOKENS_HARD_CAP, MAX_TOKENS_HARD_CAP),
        temperature: o.temperature ?? 0.2,
        system: o.system,
        messages: [{ role: 'user', content: o.user }],
      }),
    });
    if (!res.ok) throw new WebMCPError('UPSTREAM_FAILED', `anthropic ${res.status}: ${await res.text()}`);
    const j = (await res.json()) as { content: Array<{ type: string; text?: string }> };
    return j.content?.find((c) => c.type === 'text')?.text ?? '';
  }
}

class OpenAIProvider implements LlmProvider {
  readonly id = 'openai' as const;
  constructor(
    private readonly apiKey: string,
    private readonly model = process.env.OPENAI_MODEL ?? 'gpt-4o',
    private readonly baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  ) {}
  async complete(o: LlmCompleteOpts): Promise<string> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        max_tokens: Math.min(o.maxTokens ?? MAX_TOKENS_HARD_CAP, MAX_TOKENS_HARD_CAP),
        temperature: o.temperature ?? 0.2,
        messages: [
          { role: 'system', content: o.system },
          { role: 'user', content: o.user },
        ],
      }),
    });
    if (!res.ok) throw new WebMCPError('UPSTREAM_FAILED', `openai ${res.status}: ${await res.text()}`);
    const j = (await res.json()) as { choices: Array<{ message: { content?: string } }> };
    return j.choices?.[0]?.message?.content ?? '';
  }
}

/**
 * Bedrock Converse — supports two auth modes:
 *
 *   1. **Bearer API key** (recommended; new AWS Bedrock long-term keys, format `ABSK...`).
 *      Set `BEDROCK_API_KEY` env. No SigV4, no `aws4fetch` dep — plain `fetch` + Bearer header.
 *   2. **SigV4** (legacy). Set `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`. Lazy-loads
 *      `aws4fetch` (optional dep). Used only when the API key is not provided.
 *
 * Single class. No duplicated auth logic. Per-call branch on apiKey presence.
 */
class BedrockProvider implements LlmProvider {
  readonly id = 'bedrock' as const;
  constructor(
    private readonly region = process.env.BEDROCK_REGION ?? process.env.AWS_REGION ?? 'us-east-1',
    private readonly model = process.env.BEDROCK_MODEL ?? 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
    private readonly apiKey = process.env.BEDROCK_API_KEY ?? '',
    private readonly accessKey = process.env.AWS_ACCESS_KEY_ID ?? '',
    private readonly secretKey = process.env.AWS_SECRET_ACCESS_KEY ?? '',
    private readonly sessionToken = process.env.AWS_SESSION_TOKEN,
  ) {}

  async complete(o: LlmCompleteOpts): Promise<string> {
    const url = `https://bedrock-runtime.${this.region}.amazonaws.com/model/${this.model}/converse`;
    const body = JSON.stringify({
      system: [{ text: o.system }],
      messages: [{ role: 'user', content: [{ text: o.user }] }],
      inferenceConfig: {
        maxTokens: Math.min(o.maxTokens ?? MAX_TOKENS_HARD_CAP, MAX_TOKENS_HARD_CAP),
        temperature: o.temperature ?? 0.2,
      },
    });

    const res = this.apiKey ? await this.fetchWithBearer(url, body) : await this.fetchWithSigV4(url, body);
    if (!res.ok) throw new WebMCPError('UPSTREAM_FAILED', `bedrock ${res.status}: ${await res.text()}`);
    const j = (await res.json()) as { output?: { message?: { content?: Array<{ text?: string }> } } };
    return j.output?.message?.content?.[0]?.text ?? '';
  }

  /** New-style API-key path. Plain fetch with Authorization: Bearer. */
  private async fetchWithBearer(url: string, body: string): Promise<Response> {
    return fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body,
    });
  }

  /** Legacy SigV4 path via aws4fetch (lazy-loaded). */
  private async fetchWithSigV4(url: string, body: string): Promise<Response> {
    if (!this.accessKey || !this.secretKey) {
      throw new WebMCPError(
        'VALIDATION_FAILED',
        'BEDROCK requires BEDROCK_API_KEY (preferred) or AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY',
      );
    }
    const mod = await import('aws4fetch').catch(() => null);
    if (!mod) throw new WebMCPError('UPSTREAM_FAILED', 'aws4fetch missing — install for Bedrock SigV4 support');
    const { AwsClient } = mod as unknown as { AwsClient: new (opts: Record<string, unknown>) => { fetch: typeof fetch } };
    const client = new AwsClient({
      accessKeyId: this.accessKey,
      secretAccessKey: this.secretKey,
      ...(this.sessionToken ? { sessionToken: this.sessionToken } : {}),
      service: 'bedrock',
      region: this.region,
    });
    return client.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  }
}

/**
 * Factory. Returns null when no provider configured — callers MUST handle the null
 * (e.g., scanner.analyze() skips its LLM pass and falls back to web3 detectors only).
 */
export function getLlmProvider(): LlmProvider | null {
  const id = (process.env.LLM_PROVIDER ?? '').toLowerCase();
  if (!id) return null;
  if (id === 'anthropic') {
    const k = process.env.ANTHROPIC_API_KEY;
    if (!k) throw new WebMCPError('VALIDATION_FAILED', 'LLM_PROVIDER=anthropic requires ANTHROPIC_API_KEY');
    return new AnthropicProvider(k);
  }
  if (id === 'openai') {
    const k = process.env.OPENAI_API_KEY;
    if (!k) throw new WebMCPError('VALIDATION_FAILED', 'LLM_PROVIDER=openai requires OPENAI_API_KEY');
    return new OpenAIProvider(k);
  }
  if (id === 'bedrock') return new BedrockProvider();
  throw new WebMCPError('VALIDATION_FAILED', `unknown LLM_PROVIDER: ${id}`);
}
