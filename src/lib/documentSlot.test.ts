import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { documentInSlot, needsReextract, readySibling, reextractJobId } from "./documentSlot.js";

const certificate = {
  type: "CERTIFICATE",
  degreeLevel: "bachelor" as string | null,
  sha256: "abc",
  status: "DONE",
  text: "CONSOLIDATED MARKS MEMO",
};

describe("upload dedupe by slot", () => {
  it("keeps the same file in a different slot instead of returning the other one", () => {
    const transcriptSlot = { type: "TRANSCRIPT", degreeLevel: "bachelor", sha256: "abc" };
    assert.equal(documentInSlot([certificate], transcriptSlot), null);
    assert.equal(documentInSlot([certificate], { ...transcriptSlot, type: "CERTIFICATE" })?.type, "CERTIFICATE");
    const ready = readySibling([certificate], transcriptSlot);
    assert.equal(ready?.status, "DONE");
    assert.equal(ready?.text, certificate.text);
  });

  it("reads a failed file again when it is uploaded to the same slot", () => {
    assert.equal(needsReextract({ status: "FAILED", text: null }), true);
    assert.equal(needsReextract({ status: "DONE", text: "  " }), true);
    assert.equal(needsReextract(certificate), false);
    assert.equal(needsReextract({ status: "EXTRACTING", text: null }), false);
    const first = reextractJobId("doc1", 1000);
    assert.notEqual(first, "doc1");
    assert.notEqual(first, reextractJobId("doc1", 2000));
    assert.equal(first.includes(":"), false);
  });
});
