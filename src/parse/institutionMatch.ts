/**
 * Institution string equivalence helpers for merge conflicts.
 */

const FILLER = new Set(["of", "the", "and", "at", "for", "in", "a", "an"]);

/** Lowercase, strip parentheticals, drop filler words, collapse whitespace. */
export function normalizeInstitutionCore(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w))
    .join(" ");
}

/** Acronym from significant words, e.g. Government College University Faisalabad → GCUF. */
export function institutionAcronym(value: string): string {
  const core = normalizeInstitutionCore(value);
  if (!core) return "";
  return core
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!)
    .join("")
    .toUpperCase();
}

/**
 * True when one string is (or contains) an acronym of the other after
 * stripping campus parentheticals / filler words.
 */
export function isLikelyAcronymMatch(a: string, b: string): boolean {
  if (!a?.trim() || !b?.trim()) return false;

  const coreA = normalizeInstitutionCore(a);
  const coreB = normalizeInstitutionCore(b);
  if (!coreA || !coreB) return false;
  if (coreA === coreB) return true;

  const compactA = coreA.replace(/\s+/g, "");
  const compactB = coreB.replace(/\s+/g, "");
  if (compactA === compactB) return true;

  const acronymA = institutionAcronym(a);
  const acronymB = institutionAcronym(b);
  if (!acronymA || !acronymB) return false;

  // Short form equals acronym of the other (GCUF vs Government College University Faisalabad)
  if (compactA === acronymB.toLowerCase() || compactB === acronymA.toLowerCase()) {
    return true;
  }

  // Contained forms: "gcuf" inside acronym or vice versa when lengths differ enough
  const short = compactA.length <= compactB.length ? compactA : compactB;
  const longAcronym =
    compactA.length <= compactB.length ? acronymB.toLowerCase() : acronymA.toLowerCase();
  if (short.length >= 3 && (longAcronym === short || longAcronym.includes(short))) {
    // Avoid over-match: short must look like an acronym (mostly letters, no spaces already)
    if (/^[a-z]{3,8}$/.test(short)) return true;
  }

  return false;
}

/**
 * Same name with a location tail added or dropped: "Biju Patnaik University
 * of Technology" and "…, Odisha". The shorter name needs three or more
 * significant words, so "University of Technology" alone never matches.
 */
export function sameInstitutionIgnoringLocation(a: string, b: string): boolean {
  const left = normalizeInstitutionCore(a);
  const right = normalizeInstitutionCore(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  return shorter.split(" ").length >= 3 && longer.startsWith(`${shorter} `);
}

/** Name before the first comma ("Government College of Technology"). */
function institutionBody(value: string): string {
  return normalizeInstitutionCore(value.split(",")[0] ?? "");
}

/**
 * One student's yearly cards (same registration): the same college name with
 * a different location line is one college. A different college name stays
 * separate.
 */
export function sameInstitution(a: string, b: string): boolean {
  if (sameInstitutionIgnoringLocation(a, b)) return true;
  const left = normalizeInstitutionCore(a);
  const right = normalizeInstitutionCore(b);
  if (!left || !right) return false;
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  if (shorter.length >= 20 && longer.includes(shorter)) return true;
  const body = institutionBody(a);
  return body.split(" ").length >= 3 && body === institutionBody(b);
}

/** Most frequent spelling, then the longest. */
export function preferredInstitution(names: Array<string | null | undefined>): string | null {
  const values = names
    .map((name) => name?.replace(/\s+/g, " ").trim() ?? "")
    .filter((name) => name.length > 0);
  if (!values.length) return null;
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]),
  )[0]![0];
}

/**
 * Map each spelling to one name when the spellings are the same college.
 * A different college is left as its own spelling.
 */
export function unifyNearInstitutions(
  names: Array<string | null | undefined>,
): Map<string, string> {
  const values = names
    .map((name) => name?.replace(/\s+/g, " ").trim() ?? "")
    .filter((name) => name.length > 0);
  const unique = [...new Set(values)];
  const parent = new Map(unique.map((value) => [value, value]));
  const find = (value: string): string => {
    const current = parent.get(value) ?? value;
    if (current === value) return value;
    const root = find(current);
    parent.set(value, root);
    return root;
  };
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      if (sameInstitution(unique[i]!, unique[j]!)) parent.set(find(unique[i]!), find(unique[j]!));
    }
  }
  const groups = new Map<string, string[]>();
  for (const value of values) {
    const root = find(value);
    const list = groups.get(root) ?? [];
    list.push(value);
    groups.set(root, list);
  }
  const chosen = new Map<string, string>();
  for (const list of groups.values()) {
    const pick = preferredInstitution(list);
    if (!pick) continue;
    for (const value of new Set(list)) chosen.set(value, pick);
  }
  return chosen;
}
