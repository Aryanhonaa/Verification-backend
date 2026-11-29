import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyNoMatch } from "./assessCase.js";
import { rejectWithoutSubjects } from "./manualOccupation.js";

describe("empty assessment", () => {
  it("returns the reason and no occupation card when nothing was read", () => {
    const result = emptyNoMatch(
      "No transcript text available to assess. Upload and extract a transcript first.",
    );
    assert.deepEqual(result.candidates, []);
    assert.equal(result.extractedSubjects.length, 0);
    assert.match(result.explanation, /No transcript text available/);
    assert.equal(result.anzscoCode, null);
  });

  it("blocks manual selection and risk when there are no saved subjects", () => {
    const blocked = rejectWithoutSubjects(0);
    assert.ok(blocked);
    assert.match(blocked.message, /No saved subjects/);
    assert.equal(rejectWithoutSubjects(26), null);
  });
});
