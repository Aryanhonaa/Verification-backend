import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractWithRetry, isTransientExtractError, shouldRetryExtract } from "./extractRetry.js";

describe("extract retry", () => {
  it("retries once after a dropped connection and returns the second read", async () => {
    const results = [
      { ok: false, error: "fetch failed (ECONNRESET)" },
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
    assert.deepEqual(retried, ["fetch failed (ECONNRESET)"]);
  });

  it("does not retry a proxy 502 or a header timeout", () => {
    assert.equal(isTransientExtractError("Extractor HTTP 502"), false);
    assert.equal(isTransientExtractError("Extractor HTTP 504"), false);
    assert.equal(isTransientExtractError("fetch failed (UND_ERR_HEADERS_TIMEOUT)"), false);
    assert.equal(isTransientExtractError("Extractor HTTP 503"), true);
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

  it("retries a scanned PDF whose OCR came back empty", async () => {
    const results = [
      { ok: false, raw_text: "", method: "ocr_failed" },
      { ok: true, raw_text: "PUNJAB BOARD OF TECHNICAL EDUCATION" },
    ];
    let calls = 0;
    const reasons: string[] = [];
    const out = await extractWithRetry(async () => results[calls++]!, {
      scanned: true,
      onRetry: (reason) => {
        reasons.push(reason);
      },
    });
    assert.equal(calls, 2);
    assert.equal(out.raw_text, "PUNJAB BOARD OF TECHNICAL EDUCATION");
    assert.deepEqual(reasons, ["OCR returned no text"]);
  });

  it("does not retry an empty DOCX", async () => {
    let calls = 0;
    await extractWithRetry(async () => {
      calls++;
      return { ok: false, raw_text: "" };
    });
    assert.equal(calls, 1);
    assert.equal(shouldRetryExtract({ ok: false, raw_text: "" }, false), false);
    assert.equal(shouldRetryExtract({ ok: false, error: "Extraction timed out" }, true), false);
    assert.equal(shouldRetryExtract({ ok: false, error: "Extraction timed out" }, false, true), true);
  });

  it("retries one fast-read timeout and keeps the second read", async () => {
    const results = [
      { ok: false, error: "Extraction timed out" },
      { ok: true, raw_text: "Bachelor of Engineering" },
    ];
    let calls = 0;
    const out = await extractWithRetry(async () => results[calls++]!, {
      retryTimeout: true,
      scanned: false,
    });
    assert.equal(calls, 2);
    assert.equal(out.raw_text, "Bachelor of Engineering");
  });
});
