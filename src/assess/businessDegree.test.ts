import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { businessKeyword, caseBusinessDegree } from "./businessDegree.js";

/** Same titles as Verification-Frontend lib/businessDegree.test.ts (the two matchers must agree). */
const KEYWORD_CASES: Array<[string, string | null, string | null]> = [
  ["Bachelor of Business Administration", null, "Business Administration"],
  ["BBA (Hons)", null, "BBA"],
  ["M.B.A.", null, "MBA"],
  ["B.Com", null, "B.Com"],
  ["Bachelor of Commerce", null, "Commerce"],
  ["Master of Public Administration", null, "Public Administration"],
  ["Bachelor of Science", "Accounting", "Accounting"],
  ["Master of Science", "Finance", "Finance"],
  ["Bachelor of Arts in Economics", null, "Economics"],
  ["Bachelor of Marketing", null, "Marketing"],
  ["Bachelor of Hotel Management", null, "Management"],
  ["Master of Engineering Management", null, null],
  ["MBA in Engineering Management", null, null],
  ["B.Tech in Civil Engineering", null, null],
  ["Bachelor of Science", "Industrial Engineering and Management", null],
  ["Bachelor of Arts", null, null],
  ["Bachelor of Computer Science", null, null],
];

describe("business keyword", () => {
  for (const [title, field, expected] of KEYWORD_CASES) {
    it(`${title}${field ? ` / ${field}` : ""} → ${expected ?? "none"}`, () => {
      assert.equal(businessKeyword(title, field), expected);
    });
  }
});

describe("case-level business flag (Clients list, Approval)", () => {
  const bba = { degreeLevel: "bachelor", degreeTitle: "Bachelor of Business Administration" };

  it("uses the titles before the case is assessed", () => {
    const flag = caseBusinessDegree({ qualifications: [bba] });
    assert.equal(flag?.keyword, "Business Administration");
    assert.match(flag!.reason, /manual review, not automatic scoring/);
  });

  it("no flag with an engineering qualification on file, or the tick on another (non-business) degree", () => {
    assert.equal(
      caseBusinessDegree({
        qualifications: [bba, { degreeLevel: "diploma", degreeTitle: "Diploma in Civil Engineering" }],
      }),
      null,
    );
    const mba = { degreeLevel: "master", degreeTitle: "Master of Business Administration" };
    const btech = { degreeLevel: "bachelor", degreeTitle: "Bachelor of Technology" };
    assert.equal(caseBusinessDegree({ qualifications: [mba, btech], engineeringTitledDegree: true }), null);
  });

  it("the tick never switches off the flag on the business degree itself", () => {
    assert.equal(
      caseBusinessDegree({ qualifications: [bba], engineeringTitledDegree: true })?.keyword,
      "Business Administration",
    );
  });

  it("a business diploma is not flagged", () => {
    assert.equal(
      caseBusinessDegree({ qualifications: [{ degreeLevel: "diploma", degreeTitle: "Diploma of Business" }] }),
      null,
    );
  });

  it("follows Gate 1 once assessed, including a saved 'no flag'", () => {
    const gateFlag = { title: "BBA", field: null, keyword: "BBA", reason: "r" };
    assert.deepEqual(
      caseBusinessDegree({ resultJson: { gate1: { businessDegree: gateFlag } }, qualifications: [] }),
      gateFlag,
    );
    assert.equal(caseBusinessDegree({ resultJson: { gate1: { businessDegree: null } }, qualifications: [bba] }), null);
    // Saved before the flag existed: the titles decide.
    assert.equal(caseBusinessDegree({ resultJson: { gate1: {} }, qualifications: [bba] })?.keyword, "Business Administration");
  });
});
