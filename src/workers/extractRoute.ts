/**
 * How a file moves through extract. Native text finishes on the fast read.
 * A scan is queued on its own and never occupies a fast slot.
 */

export type ExtractStep = "text" | "ocr" | "fail";

export function shouldStartFastExtract(status: string): boolean {
  return status === "QUEUED" || status === "FAILED";
}

export function shouldStartOcrExtract(status: string): boolean {
  return status === "QUEUED" || status === "FAILED" || status === "EXTRACTING";
}

export function decideExtractStep(result: {
  ok?: boolean;
  needs_ocr?: boolean;
  raw_text?: string;
}): ExtractStep {
  if (result.needs_ocr) return "ocr";
  if (result.ok && (result.raw_text ?? "").trim()) return "text";
  return "fail";
}
