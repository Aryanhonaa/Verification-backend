import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractWithRetry, isTransientExtractError } from "./extractRetry.js";

describe("extract retry", () => {
  it("retries once after fetch failed and returns the second read", async () => {
    const results = [
      { ok: false, error: "fetch failed (UND_ERR_HEADERS_TIMEOUT)" },
      { ok: true, raw_text: "page text" },
    ];
    let calls = 0;
    const retried: string[] = [];
    const out = await extractWithRetry(async () => results[calls++]!, {
      onRetry: (error) => {
        retried.push(error);
      },
    });
    assert.equal(calls, 2);
    assert.equal(out.ok, true);
    assert.deepEqual(retried, ["fetch failed (UND_ERR_HEADERS_TIMEOUT)"]);
  });

  it("marks it failed after the one retry", async () => {
    let calls = 0;
    const out = await extractWithRetry(async () => {
      calls++;
      return { ok: false, error: "fetch failed" };
    });
    assert.equal(calls, 2);
    assert.equal(out.ok, false);
  });

  it("does not retry an unreadable file or our own timeout", async () => {
    assert.equal(isTransientExtractError("Extraction produced no text"), false);
    assert.equal(isTransientExtractError("Extraction timed out"), false);
    assert.equal(isTransientExtractError("Extractor HTTP 503"), true);
    let calls = 0;
    await extractWithRetry(async () => {
      calls++;
      return { ok: false, error: "Unsupported PDF" };
    });
    assert.equal(calls, 1);
  });
});
