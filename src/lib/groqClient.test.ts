import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateJsonGroq, GROQ_RETRY_DELAYS_MS } from "./groqClient.js";

const key = { name: "GROQ_API_KEY_1", value: "test" };

function okResponse(content: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }] }),
    { status: 200 },
  );
}

function scriptedFetch(responses: Array<() => Response>) {
  let calls = 0;
  const fetchImpl = (async () => responses[calls++]!()) as unknown as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

describe("Groq retry", () => {
  it("retries 429 then 503 with 2s / 5s waits and returns the third answer", async () => {
    const waits: number[] = [];
    const { fetchImpl, calls } = scriptedFetch([
      () => new Response(JSON.stringify({ error: { message: "rate limit" } }), { status: 429 }),
      () => new Response("Service Unavailable", { status: 503 }),
      () => okResponse({ rows: [] }),
    ]);
    const out = await generateJsonGroq("p", "s", {
      apiKey: key,
      fetchImpl,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    assert.deepEqual(out.data, { rows: [] });
    assert.equal(calls(), 3);
    assert.deepEqual(waits, GROQ_RETRY_DELAYS_MS);
    assert.deepEqual(GROQ_RETRY_DELAYS_MS, [2000, 5000]);
  });

  it("waits for Retry-After when Groq asks for longer", async () => {
    const waits: number[] = [];
    const { fetchImpl } = scriptedFetch([
      () => new Response("{}", { status: 429, headers: { "retry-after": "4" } }),
      () => okResponse({ ok: true }),
    ]);
    await generateJsonGroq("p", "s", { apiKey: key, fetchImpl, sleep: async (ms) => void waits.push(ms) });
    assert.deepEqual(waits, [4000]);
  });

  it("gives up after two retries", async () => {
    const { fetchImpl, calls } = scriptedFetch([
      () => new Response("{}", { status: 503 }),
      () => new Response("{}", { status: 503 }),
      () => new Response("{}", { status: 503 }),
    ]);
    await assert.rejects(
      generateJsonGroq("p", "s", { apiKey: key, fetchImpl, sleep: async () => undefined }),
      /Groq HTTP 503/,
    );
    assert.equal(calls(), 3);
  });

  it("does not retry a 400 or when retries are off", async () => {
    const bad = scriptedFetch([() => new Response("{}", { status: 400 })]);
    await assert.rejects(generateJsonGroq("p", "s", { apiKey: key, fetchImpl: bad.fetchImpl }), /HTTP 400/);
    assert.equal(bad.calls(), 1);
    const off = scriptedFetch([() => new Response("{}", { status: 429 })]);
    await assert.rejects(
      generateJsonGroq("p", "s", { apiKey: key, fetchImpl: off.fetchImpl, retryDelaysMs: [] }),
      /rate limited/,
    );
    assert.equal(off.calls(), 1);
  });

  it("does not start a retry past the deadline", async () => {
    const { fetchImpl, calls } = scriptedFetch([() => new Response("{}", { status: 503 })]);
    await assert.rejects(
      generateJsonGroq("p", "s", {
        apiKey: key,
        fetchImpl,
        deadlineMs: Date.now() + 1000,
        sleep: async () => undefined,
      }),
      /HTTP 503/,
    );
    assert.equal(calls(), 1);
  });
});
