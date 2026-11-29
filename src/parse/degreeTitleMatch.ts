const FILLER = new Set(["of", "in", "and", "the"]);

const DEGREE = { b: "bachelor", m: "master" } as const;

/** Second half of a split abbreviation: B. Tech, M. E., B. Sc. */
const SUBJECT: Record<string, string> = {
  tech: "technology",
  e: "engineering",
  eng: "engineering",
  engg: "engineering",
  sc: "science",
  s: "science",
  a: "arts",
  arch: "architecture",
  com: "commerce",
};

/** Joined abbreviations anywhere in the title. */
const JOINED: Record<string, string> = {
  btech: "bachelor technology",
  beng: "bachelor engineering",
  bsc: "bachelor science",
  barch: "bachelor architecture",
  bcom: "bachelor commerce",
  mtech: "master technology",
  meng: "master engineering",
  msc: "master science",
};

/** Short joined forms that are only an abbreviation as the first word. */
const LEADING: Record<string, string> = {
  be: "bachelor engineering",
  bs: "bachelor science",
  ba: "bachelor arts",
  me: "master engineering",
  ms: "master science",
  ma: "master arts",
};

/**
 * Comparison key for a degree title: B.Tech, B.E., B.Sc, M.Tech, M.E. and
 * the like become the full words, and filler words drop out, so
 * "B.Tech in Civil Engineering" and "Bachelor of Technology in Civil
 * Engineering" share one key.
 */
export function degreeTitleKey(value: string | null | undefined): string {
  if (!value) return "";
  const tokens = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const next = tokens[i + 1];
    if ((token === "b" || token === "m") && next && SUBJECT[next]) {
      out.push(DEGREE[token], SUBJECT[next]);
      i++;
      continue;
    }
    const expanded = JOINED[token] ?? (i === 0 ? LEADING[token] : undefined);
    if (expanded) {
      out.push(...expanded.split(" "));
      continue;
    }
    out.push(token);
  }
  return out.filter((word) => !FILLER.has(word)).join(" ");
}
