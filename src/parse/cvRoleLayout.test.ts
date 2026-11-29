import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rolesFromDurationLayout, shortDate, withLlmDomainMatch } from "./cvRoleLayout.js";
import { mergeExperienceParts } from "./groqFormParse.js";
import { BPUT_CV_EXPERIENCE } from "./fixtures/realTexts.js";

const EXPECTED = [
  ["Kalpataru Projects International Limited", "QC Supervisor Civil & Structural", "Nov 2024", "Present"],
  ["Northtide Construction Limited (Sterling Oil Exploration & Energy Production Co. Ltd.)", "Quality Control Inspector (Civil)", "Oct 2022", "Oct 2024"],
  ["Sinopec Engineering Group", "QC Inspector (Civil)", "Mar 2022", "Aug 2022"],
  ["Srinibas Pradhan Construction Pvt. Ltd.", "Civil Engineer (Site & Billing)", "Jan 2020", "Mar 2022"],
  ["Tata Projects Limited", "Consultant (Civil)", "Aug 2019", "Dec 2019"],
  ["Punj Lloyd Construction Contracting Company Limited", "QC Inspector (Civil)", "Jan 2018", "Jan 2019"],
  ["Sinopec Engineering Group", "QC Inspector (Civil)", "Sep 2015", "Sep 2017"],
  ["Hind China Construction Pvt. Ltd.", "Civil Engineer (Site & Billing)", "May 2014", "Aug 2015"],
  ["FineHope Allied Engg. (I) Pvt. Ltd.", "Senior Site Supervisor (Civil)", "Jul 2010", "Aug 2011"],
  ["Om Astha Construction Pvt. Ltd.", "Senior Site Supervisor (Civil)", "Jun 2007", "Jul 2010"],
];

/** What one Groq read saved for this CV: the second Sinopec role was missing. */
const LLM_READ = EXPECTED.filter((row) => row[2] !== "Sep 2015").map(([employer, title, start, end]) => ({
  employer: employer!,
  title: title!,
  start: start!,
  end: end!,
  domainMatch: true,
}));

describe("CV roles from Duration / Position lines", () => {
  it("lists every role in this CV's Work Experience section, both Sinopec roles included", () => {
    const rows = rolesFromDurationLayout(BPUT_CV_EXPERIENCE);
    assert.equal(rows.length, 10);
    assert.deepEqual(
      rows.map((r) => [r.employer, r.title, r.start, r.end]),
      EXPECTED,
    );
  });

  it("gives the same roles on every read", () => {
    const first = JSON.stringify(rolesFromDurationLayout(BPUT_CV_EXPERIENCE));
    for (let i = 0; i < 3; i++) {
      assert.equal(JSON.stringify(rolesFromDurationLayout(BPUT_CV_EXPERIENCE)), first);
    }
  });

  it("keeps the role the AI read missed and takes its engineering flag for the others", () => {
    const rows = withLlmDomainMatch(rolesFromDurationLayout(BPUT_CV_EXPERIENCE), LLM_READ);
    assert.equal(rows.length, 10);
    assert.equal(rows.filter((r) => r.domainMatch === true).length, 9);
    assert.equal(rows[6]!.start, "Sep 2015");
    assert.equal(rows[6]!.domainMatch, null);
  });

  it("does not merge the same employer and title on another project", () => {
    const merged = mergeExperienceParts([
      {
        rows: [
          { employer: "Sinopec Engineering Group", title: "QC Inspector (Civil)", start: "Mar 2022", end: "Aug 2022", domainMatch: true },
          { employer: "Sinopec Engineering Group", title: "QC Inspector (Civil)", start: "Sep 2015", end: "Sep 2017", domainMatch: true },
          { employer: "Sinopec Engineering Group", title: "QC Inspector (Civil)", start: "Mar 2022", end: "Aug 2022", domainMatch: true },
        ],
      },
    ]) as { rows: unknown[] };
    assert.equal(merged.rows.length, 2);
  });

  it("finds no roles in a CV without this layout", () => {
    assert.deepEqual(rolesFromDurationLayout("Site Engineer | ABC Ltd | Jan 2020 – Present"), []);
    assert.equal(shortDate("November 2024"), "Nov 2024");
    assert.equal(shortDate("till date"), "Present");
  });
});
