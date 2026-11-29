/**
 * Groq JSON client — OpenAI-compatible chat completions.
 * One request per provided API key (no key rotation / fallback).
 */
import { z } from "zod";
import "../config.js"; // ensure .env is loaded before reading process.env

const PLACEHOLDERS = new Set(["", "YOUR_API_KEY_HERE", "your_api_key_here"]);
const DEFAULT_MODEL = "openai/gpt-oss-120b";
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export type GroqKey = { name: string; value: string };

export class GroqUnavailableError extends Error {
  /** 429 / 5xx / dropped connection: the same request can succeed a moment later. */
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;
  constructor(message: string, opts: { retryable?: boolean; retryAfterMs?: number | null } = {}) {
    super(message);
    this.name = "GroqUnavailableError";
    this.retryable = opts.retryable ?? false;
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

/** Waits before the 2nd and 3rd attempt on a 429 / 5xx. */
export const GROQ_RETRY_DELAYS_MS = [2_000, 5_000];
const MAX_RETRY_AFTER_MS = 10_000;

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(seconds * 1000));
}

const NETWORK_ERROR = /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR|socket|other side closed/i;

function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return fence ? fence[1].trim() : trimmed;
}

function loadModel(): string {
  const model = process.env.GROQ_MODEL?.trim();
  return model || DEFAULT_MODEL;
}

/** Load GROQ_API_KEY / GROQ_API_KEY_1..N (and optional GROQ_API_KEYS csv). */
export function loadGroqKeys(): GroqKey[] {
  const keys: GroqKey[] = [];
  const seen = new Set<string>();

  const push = (name: string, raw: string | undefined) => {
    const value = raw?.trim();
    if (!value || PLACEHOLDERS.has(value) || seen.has(value)) return;
    seen.add(value);
    keys.push({ name, value });
  };

  push("GROQ_API_KEY", process.env.GROQ_API_KEY);
  for (let i = 1; i <= 12; i++) {
    push(`GROQ_API_KEY_${i}`, process.env[`GROQ_API_KEY_${i}`]);
  }

  const csv = process.env.GROQ_API_KEYS?.trim();
  if (csv) {
    csv.split(/[,;\s]+/).forEach((value, idx) => {
      push(`GROQ_API_KEYS_${idx + 1}`, value);
    });
  }

  return keys;
}

export function groqIsConfigured(): boolean {
  return loadGroqKeys().length > 0;
}

export type GenerateJsonGroqOpts = {
  /** Required: bind this call to one specific key (parallel fan-out). */
  apiKey: GroqKey;
  maxTokens?: number;
  requestTimeoutMs?: number;
  responseSchema?: z.ZodType;
  model?: string;
  /** Waits before each retry of a 429 / 5xx; [] turns retries off. */
  retryDelaysMs?: number[];
  /** No retry starts after this time (epoch ms). */
  deadlineMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

type GroqChatResponse = {
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | null };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string; type?: string; code?: string };
};

type GroqResult = { data: Record<string, unknown>; keyUsed: string; modelUsed: string };

/** One Groq request; a 429 / 5xx / dropped connection is retried with backoff. */
export async function generateJsonGroq(
  prompt: string,
  systemPrompt: string,
  opts: GenerateJsonGroqOpts,
): Promise<GroqResult> {
  const delays = opts.retryDelaysMs ?? GROQ_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestOnce(prompt, systemPrompt, opts);
    } catch (err) {
      const delay = delays[attempt];
      if (!(err instanceof GroqUnavailableError) || !err.retryable || delay == null) throw err;
      const wait = Math.max(delay, err.retryAfterMs ?? 0);
      if (opts.deadlineMs != null && Date.now() + wait >= opts.deadlineMs) throw err;
      console.warn(
        `[groq] ${err.message.slice(0, 160)} — retry ${attempt + 1}/${delays.length} in ${wait}ms`,
      );
      await sleep(wait);
    }
  }
}

async function requestOnce(
  prompt: string,
  systemPrompt: string,
  opts: GenerateJsonGroqOpts,
): Promise<GroqResult> {
  const key = opts.apiKey;
  if (!key?.value) {
    throw new GroqUnavailableError("Groq API key missing");
  }

  const model = opts.model?.trim() || loadModel();
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
  const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
  const started = Date.now();

  console.log(
    `[groq] → request model=${model} key=${key.name} ` +
      `promptChars=${prompt.length} systemChars=${systemPrompt.length} ` +
      `maxTokens=${maxTokens} timeoutMs=${requestTimeoutMs}`,
  );

  try {
    const res = await (opts.fetchImpl ?? fetch)(GROQ_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key.value}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
      }),
    });

    const elapsed = Date.now() - started;
    const rawBody = await res.text();

    if (!res.ok) {
      let detail = rawBody.slice(0, 400);
      try {
        const errJson = JSON.parse(rawBody) as GroqChatResponse;
        detail = errJson.error?.message ?? detail;
      } catch {
        /* keep raw */
      }
      const retry = {
        retryable: res.status === 429 || res.status >= 500,
        retryAfterMs: retryAfterMs(res.headers.get("retry-after")),
      };
      if (res.status === 429) {
        throw new GroqUnavailableError(
          `Groq rate limited on ${key.name}: ${detail}`,
          retry,
        );
      }
      throw new GroqUnavailableError(
        `Groq HTTP ${res.status} on ${key.name}: ${detail}`,
        retry,
      );
    }

    let parsedRes: GroqChatResponse;
    try {
      parsedRes = JSON.parse(rawBody) as GroqChatResponse;
    } catch {
      throw new GroqUnavailableError(
        `Groq returned non-JSON envelope on ${key.name}`,
      );
    }

    const choice = parsedRes.choices?.[0];
    const finish = choice?.finish_reason ?? null;
    const text = choice?.message?.content ?? "";

    console.log(
      `[groq] ← response model=${model} key=${key.name} elapsedMs=${elapsed} ` +
        `chars=${text.length} finish=${finish ?? "?"} ` +
        `tokens=${parsedRes.usage?.total_tokens ?? "?"}`,
    );

    if (finish === "length") {
      throw new GroqUnavailableError(
        `Groq response truncated (finish_reason=length) on ${key.name}`,
      );
    }
    if (!text.trim()) {
      throw new GroqUnavailableError(`Empty Groq response on ${key.name}`);
    }

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(stripJsonFence(text)) as Record<string, unknown>;
    } catch (err) {
      throw new GroqUnavailableError(
        `Invalid JSON from Groq on ${key.name}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    if (opts.responseSchema) {
      data = opts.responseSchema.parse(data) as Record<string, unknown>;
    }

    return { data, keyUsed: key.name, modelUsed: model };
  } catch (err) {
    if (err instanceof GroqUnavailableError) throw err;
    if (controller.signal.aborted) {
      throw new GroqUnavailableError(
        `Groq request timed out after ${requestTimeoutMs}ms on ${key.name}`,
      );
    }
    const cause =
      err instanceof Error && err.cause && typeof err.cause === "object"
        ? (err.cause as { code?: string }).code
        : undefined;
    const message = err instanceof Error ? err.message : String(err);
    throw new GroqUnavailableError(cause ? `${message} (${cause})` : message, {
      retryable: NETWORK_ERROR.test(`${message} ${cause ?? ""}`),
    });
  } finally {
    clearTimeout(timer);
  }
}
