import type { ExperienceExtract } from "./schemas.js";

type Row = ExperienceExtract["rows"][number];

const DATES_LABEL = "(?:duration|period|dates?|tenure)";
const TITLE_LABEL = "(?:position|designation|role|title|job\\s+title)";
const DATES_THEN_TITLE = new RegExp(
  `^${DATES_LABEL}\\s*[:\\-–]\\s*(.+?)\\s*[|•,;]\\s*${TITLE_LABEL}\\s*[:\\-–]\\s*(.+)$`,
  "i",
);
const TITLE_THEN_DATES = new RegExp(
  `^${TITLE_LABEL}\\s*[:\\-–]\\s*(.+?)\\s*[|•,;]\\s*${DATES_LABEL}\\s*[:\\-–]\\s*(.+)$`,
  "i",
);
/** Lines between the employer and the dates line in this layout. */
const DETAIL_LINE = /^(?:project|client|location|site|consultant|contractor|scope|department)\s*[:\-–]/i;
const RANGE_SPLIT = /\s*(?:–|—|-|\bto\b|\btill\b|\buntil\b)\s*/i;

const MONTHS: Record<string, string> = {
  jan: "Jan", feb: "Feb", mar: "Mar", apr: "Apr", may: "May", jun: "Jun",
  jul: "Jul", aug: "Aug", sep: "Sep", oct: "Oct", nov: "Nov", dec: "Dec",
};

/** "November 2024" → "Nov 2024"; "Present" / "till date" → "Present"; other text kept. */
export function shortDate(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (/present|current|ongoing|till\s+date|to\s+date|\bnow\b/i.test(value)) return "Present";
  const m = value.match(/^([a-z]{3})[a-z]*\.?\s*,?\s*((?:19|20)\d{2})$/i);
  const month = m ? MONTHS[m[1]!.toLowerCase()] : undefined;
  return month ? `${month} ${m![2]}` : value;
}

function splitRange(range: string): { start: string | null; end: string | null } {
  const [start, ...rest] = range.split(RANGE_SPLIT);
  return { start: shortDate(start), end: shortDate(rest.join(" ")) };
}

function employerAbove(lines: string[], index: number): string | null {
  for (let i = index - 1; i >= 0 && i >= index - 4; i--) {
    const line = lines[i]!;
    if (DETAIL_LINE.test(line)) continue;
    if (line.length > 120 || /^[•●*\-–]/.test(line) || /:$/.test(line)) return null;
    return line;
  }
  return null;
}

/**
 * Roles from the "Employer / Project: … / Client: … / Duration: X – Y |
 * Position: Z" CV layout: one row per dates line, in CV order. Same employer
 * and title on another project is its own row. Read straight from the text,
 * so every read of the same CV gives the same roles.
 */
export function rolesFromDurationLayout(text: string): Row[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const rows: Row[] = [];
  lines.forEach((line, index) => {
    const datesFirst = line.match(DATES_THEN_TITLE);
    const titleFirst = datesFirst ? null : line.match(TITLE_THEN_DATES);
    if (!datesFirst && !titleFirst) return;
    const range = datesFirst ? datesFirst[1]! : titleFirst![2]!;
    const title = (datesFirst ? datesFirst[2]! : titleFirst![1]!).trim();
    rows.push({
      employer: employerAbove(lines, index),
      title: title || null,
      ...splitRange(range),
      domainMatch: null,
    });
  });
  return rows;
}

function roleKey(row: Pick<Row, "title" | "start">): string {
  const title = (row.title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return `${title}|${shortDate(row.start) ?? ""}`;
}

/**
 * The layout's roles, each with the engineering flag the LLM gave the same
 * role (title + start). Roles the LLM missed keep a null flag.
 */
export function withLlmDomainMatch(layout: Row[], llm: Row[]): Row[] {
  const flags = new Map(llm.map((row) => [roleKey(row), row.domainMatch] as const));
  return layout.map((row) => ({ ...row, domainMatch: flags.get(roleKey(row)) ?? row.domainMatch }));
}
