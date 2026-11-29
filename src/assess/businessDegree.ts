/**
 * Business-degree flag, per qualification: a Bachelor / Master / Doctorate
 * whose own title or field of study is a business subject. With no
 * engineering qualification on file the case goes to manual review; next to
 * an engineering qualification it is not used for assessment. Matched on the
 * title and field only; an engineering word in either (e.g. "Engineering
 * Management") means it is not flagged.
 */

export type BusinessDegreeFlag = {
  title: string | null;
  field: string | null;
  /** The business keyword that matched, as listed below. */
  keyword: string;
  reason: string;
};

/** Most specific first, so "Business Administration" wins over "Business". */
export const BUSINESS_KEYWORDS: ReadonlyArray<{ keyword: string; re: RegExp }> = [
  { keyword: "Business Administration", re: /\bbusiness\s+administration\b/i },
  { keyword: "Public Administration", re: /\bpublic\s+administration\b/i },
  { keyword: "MBA", re: /\bm\.?\s?b\.?\s?a\b\.?/i },
  { keyword: "BBA", re: /\bb\.?\s?b\.?\s?a\b\.?/i },
  { keyword: "B.Com", re: /\bb\.?\s?com\b\.?/i },
  { keyword: "Commerce", re: /\bcommerce\b/i },
  { keyword: "Business", re: /\bbusiness\b/i },
  { keyword: "Accounting", re: /\baccount(?:ing|ancy)\b/i },
  { keyword: "Finance", re: /\bfinanc(?:e|ial)\b/i },
  { keyword: "Economics", re: /\beconomics?\b/i },
  { keyword: "Marketing", re: /\bmarketing\b/i },
  { keyword: "Management", re: /\bmanagement\b/i },
];

export const ENGINEERING_WORD =
  /\b(?:engineering|engineer|engg|b\.?\s?e\b\.?|b\.?\s?eng\b|m\.?\s?eng\b|b\.?\s?tech\b|m\.?\s?tech\b|b\.?\s?sc\.?\s?(?:\(\s*)?engg?\b)/i;

/** The business keyword in this title / field, or null (engineering words win). */
export function businessKeyword(
  title: string | null | undefined,
  field?: string | null,
): string | null {
  const text = [title, field].filter((v) => v?.trim()).join(" ");
  if (!text || ENGINEERING_WORD.test(text)) return null;
  return BUSINESS_KEYWORDS.find((k) => k.re.test(text))?.keyword ?? null;
}

export function businessDegreeReason(title: string | null, keyword: string): string {
  const name = title?.trim() ? `"${title.trim()}"` : "The degree";
  return `${name} is a business degree (matched "${keyword}"), so it goes to manual review, not automatic scoring.`;
}

/** The flag Gate 1 saved on an assessment result (undefined when the result predates it). */
export function businessDegreeOfResult(resultJson: unknown): BusinessDegreeFlag | null | undefined {
  const gate = (resultJson as { gate1?: { businessDegree?: BusinessDegreeFlag | null } } | null)?.gate1;
  if (!gate || !("businessDegree" in gate)) return undefined;
  return gate.businessDegree ?? null;
}

const DEGREE_LEVEL_ORDER = ["phd", "master", "bachelor"] as const;

/**
 * Case-level manual-review flag for the Clients list and Approval: Gate 1's
 * flag once the case is assessed, else the same rule on the qualification
 * titles (degrees only). None when another qualification has an engineering
 * word, or the engineering-titled tick is set and a non-business degree is on
 * file (the tick belongs to that degree, never to the business degree).
 */
export function caseBusinessDegree(input: {
  resultJson?: unknown;
  qualifications: ReadonlyArray<{ degreeLevel: string; degreeTitle: string | null }>;
  fieldsOfStudy?: ReadonlyMap<string, string | null>;
  engineeringTitledDegree?: boolean | null;
}): BusinessDegreeFlag | null {
  const saved = businessDegreeOfResult(input.resultJson);
  if (saved !== undefined) return saved;
  const fieldOf = (level: string) => input.fieldsOfStudy?.get(level) ?? null;
  const engineeringOnFile = input.qualifications.some((q) =>
    ENGINEERING_WORD.test(`${q.degreeTitle ?? ""} ${fieldOf(q.degreeLevel) ?? ""}`),
  );
  if (engineeringOnFile) return null;
  const tickedOtherDegree =
    input.engineeringTitledDegree === true &&
    input.qualifications.some(
      (q) =>
        (DEGREE_LEVEL_ORDER as readonly string[]).includes(q.degreeLevel) &&
        !businessKeyword(q.degreeTitle, fieldOf(q.degreeLevel)),
    );
  if (tickedOtherDegree) return null;
  for (const level of DEGREE_LEVEL_ORDER) {
    const q = input.qualifications.find((x) => x.degreeLevel === level);
    const flag = q ? businessDegreeFlag(q.degreeTitle, fieldOf(level)) : null;
    if (flag) return flag;
  }
  return null;
}

export function businessDegreeFlag(
  title: string | null | undefined,
  field?: string | null,
): BusinessDegreeFlag | null {
  const keyword = businessKeyword(title, field);
  if (!keyword) return null;
  const cleanTitle = title?.trim() || null;
  return {
    title: cleanTitle,
    field: field?.trim() || null,
    keyword,
    reason: businessDegreeReason(cleanTitle, keyword),
  };
}
