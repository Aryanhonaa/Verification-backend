import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { finalExamYear, parseCompletionYear } from "../assess/qualificationYear.js";
import { degreeTitleKey } from "./degreeTitleMatch.js";
import { heuristicsEducationFromText } from "./heuristics.js";
import { mergeEducation } from "./mergeEducation.js";
import {
  alignResultCardSources,
  applyPrintedCompletionYear,
  completionYearFromSources,
} from "./resultCardEducation.js";
import type { DocumentTypeLabel, PerSourceEducation } from "./schemas.js";
import {
  BPUT_CV,
  BPUT_TRANSCRIPT,
  JNTU_MEMO,
  PBTE_YEAR1,
  PBTE_YEAR2,
  PBTE_YEAR3,
} from "./fixtures/realTexts.js";

function source(
  documentId: string,
  documentType: DocumentTypeLabel,
  fields: Partial<PerSourceEducation["extract"]>,
): PerSourceEducation {
  return {
    documentId,
    documentType,
    extract: { ...heuristicsEducationFromText(""), ...fields },
  };
}

describe("JNTU marks memo completion year (stored OCR text)", () => {
  it("reads April 2018 from the final-exam line and ignores Year of Admission 2014-2015", () => {
    assert.match(JNTU_MEMO, /Month & Year of Final Exam April,2018/);
    assert.match(JNTU_MEMO, /Year of Admission:2014-2015/);
    assert.equal(finalExamYear(JNTU_MEMO), 2018);
    assert.equal(parseCompletionYear(JNTU_MEMO), 2018);
    assert.equal(heuristicsEducationFromText(JNTU_MEMO).end, "2018");
  });

  it("replaces the reader's 2015 (end of the admission pair) before the year is saved", () => {
    // What the education reader returned for this file: end of "2014-2015".
    const reader = [
      source("cert", "CERTIFICATE", { end: "2015", start: "2014" }),
      source("tx", "TRANSCRIPT", { end: "2015", start: "2014" }),
    ];
    const texts = new Map([
      ["cert", JNTU_MEMO],
      ["tx", JNTU_MEMO],
    ]);
    const printed = applyPrintedCompletionYear(reader, texts);
    assert.deepEqual(printed.map((s) => s.extract.end), ["2018", "2018"]);
    const year = completionYearFromSources(
      alignResultCardSources(printed, texts).map((s) => ({
        documentType: s.documentType,
        end: s.extract.end,
      })),
    );
    assert.equal(year, 2018);
  });

  it("prefers the final-exam line over a later issue date", () => {
    assert.equal(
      finalExamYear("Month & Year of Final Exam: July,2021\nDate of Issue: 12 March 2025"),
      2021,
    );
    assert.equal(finalExamYear("Year of Admission: 2016-2017\nDate of Issue October 1, 2021"), 2021);
    assert.equal(
      finalExamYear("Month & Year of Final Exam April,2018 Year of Admission:2014-2015"),
      2018,
    );
  });
});

describe("PBTE yearly cards institution (stored OCR text)", () => {
  it("treats NER DPS and NIGAR PHATTAK on one registration as one college, no conflict", () => {
    assert.match(PBTE_YEAR1, /GOVERNMENT COLLEGE OF TECHNOLOGY, NER DPS/);
    assert.match(PBTE_YEAR2, /GOVERNMENT COLLEGE OF TECHNOLOGY, NIGAR PHATTAK/);
    // Institution names as the reader returned them for these three cards.
    const reader = [
      source("y1", "TRANSCRIPT", { institution: "GOVERNMENT COLLEGE OF TECHNOLOGY, NER DPS" }),
      source("y2", "TRANSCRIPT", { institution: "GOVERNMENT COLLEGE OF TECHNOLOGY, NIGAR PHATTAK" }),
      source("y3", "TRANSCRIPT", { institution: "GOVERNMENT COLLEGE OF TECHNOLOGY, NIGAR PHATTAK" }),
    ];
    const texts = new Map([
      ["y1", PBTE_YEAR1],
      ["y2", PBTE_YEAR2],
      ["y3", PBTE_YEAR3],
    ]);
    const merged = mergeEducation(alignResultCardSources(reader, texts));
    assert.equal(merged.fields.institution.value, "GOVERNMENT COLLEGE OF TECHNOLOGY, NIGAR PHATTAK");
    assert.equal(merged.fields.institution.conflict, false);
    assert.deepEqual(merged.fields.institution.alternatives, []);
    assert.equal(merged.fields.degreeTitle.value, "DAE Electrical Technology");
  });
});

describe("BPUT transcript vs CV (stored text)", () => {
  it("does not flag B.Tech vs Bachelor of Technology or a dropped ', Odisha'", () => {
    assert.match(BPUT_TRANSCRIPT, /BACHELOR OF TECHNOLOGY IN CIVIL ENGINEERING/);
    assert.match(BPUT_CV, /B\.Tech in Civil Engineering\nBiju Patnaik University of Technology \| 2022/);
    const merged = mergeEducation([
      source("tx", "TRANSCRIPT", {
        degreeTitle: "Bachelor of Technology in Civil Engineering",
        institution: "Biju Patnaik University of Technology, Odisha",
      }),
      source("cv", "CV", {
        degreeTitle: "B.Tech in Civil Engineering",
        institution: "Biju Patnaik University of Technology",
      }),
    ]);
    assert.equal(merged.fields.degreeTitle.conflict, false);
    assert.deepEqual(merged.fields.degreeTitle.alternatives, []);
    assert.equal(merged.fields.institution.conflict, false);
    assert.deepEqual(merged.fields.institution.alternatives, []);
    assert.equal(merged.fields.institution.value, "Biju Patnaik University of Technology, Odisha");
  });

  it("matches the diploma college with & vs and and an extra state", () => {
    const merged = mergeEducation([
      source("tx", "TRANSCRIPT", {
        institution: "Mahamaya Institute of Medical & Technical Science, Nuapada",
      }),
      source("cv", "CV", {
        institution: "Mahamaya Institute of Medical and Technical Science, Nuapada, Odisha",
      }),
    ]);
    assert.equal(merged.fields.institution.conflict, false);
  });

  it("still flags a different degree or a different university", () => {
    const merged = mergeEducation([
      source("tx", "TRANSCRIPT", {
        degreeTitle: "Bachelor of Technology in Civil Engineering",
        institution: "University of Technology",
      }),
      source("cv", "CV", {
        degreeTitle: "B.Tech in Mechanical Engineering",
        institution: "University of Technology Sydney",
      }),
    ]);
    assert.equal(merged.fields.degreeTitle.conflict, true);
    assert.equal(merged.fields.institution.conflict, true);
  });
});

describe("degreeTitleKey", () => {
  it("expands common degree abbreviations", () => {
    const same = (a: string, b: string) => assert.equal(degreeTitleKey(a), degreeTitleKey(b), `${a} vs ${b}`);
    same("B.Tech in Civil Engineering", "Bachelor of Technology in Civil Engineering");
    same("B. Tech. ELECTRONICS & COMMUNICATION ENGINEERING", "Bachelor of Technology in Electronics and Communication Engineering");
    same("B.E. Mechanical Engineering", "Bachelor of Engineering in Mechanical Engineering");
    same("BE Civil", "Bachelor of Engineering Civil");
    same("B.Sc. Electrical Engineering", "Bachelor of Science in Electrical Engineering");
    same("M.Tech Structural Engineering", "Master of Technology in Structural Engineering");
    same("M.E. Power Systems", "Master of Engineering in Power Systems");
    same("MSc Computer Science", "Master of Science in Computer Science");
    assert.notEqual(degreeTitleKey("B.Tech Civil"), degreeTitleKey("M.Tech Civil"));
  });
});
