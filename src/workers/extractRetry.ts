export type ExtractAttempt = { ok: boolean; error?: string; raw_text?: string };

/**
 * A dropped connection or a busy extractor (large scanned PDFs on CPU OCR):
 * worth one more try. Our own timeout and a file the extractor cannot read
 * fail straight away.
 */
export function isTransientExtractError(message: string | null | undefined): boolean {
  if (!message) return false;
  if (/extraction timed out/i.test(message)) return false;
  // 502 / 504 and the header timeout mean the proxy gave up while OCR was still
  // running. A second call starts another OCR and blocks the only worker slots.
  if (/headers_timeout|extractor http 502|extractor http 504/i.test(message)) return false;
  return /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR|socket|other side closed|terminated|Extractor HTTP 5\d\d|OCR failed/i.test(
    message,
  );
}

/**
 * Worth one more read: a transient error, or OCR that returned no text for a
 * scanned file (PDF / image). A DOCX with no text is really empty.
 */
export function shouldRetryExtract(
  result: ExtractAttempt,
  scanned: boolean,
  retryTimeout = false,
): boolean {
  if (result.ok && (result.raw_text ?? "").trim()) return false;
  // The fast read aborts at 60s. A cold process can miss that once; try again.
  // The long OCR call does not (retryTimeout stays false).
  if (/extraction timed out/i.test(result.error ?? "")) return retryTimeout;
  if (isTransientExtractError(result.error)) return true;
  return scanned && !(result.raw_text ?? "").trim() && !/extraction timed out/i.test(result.error ?? "");
}

/** Run the extractor; after a retryable failure wait, then try once more. */
export async function extractWithRetry<T extends ExtractAttempt>(
  call: () => Promise<T>,
  opts: {
    retries?: number;
    delayMs?: number;
    /** PDF / PNG / JPG: an empty OCR result is retried too. */
    scanned?: boolean;
    /** Fast read only: one more try after our own 60s abort. */
    retryTimeout?: boolean;
    onRetry?: (reason: string, attempt: number) => Promise<void> | void;
  } = {},
): Promise<T> {
  const retries = opts.retries ?? 1;
  let result = await call();
  for (let attempt = 1; attempt <= retries; attempt++) {
    if (!shouldRetryExtract(result, opts.scanned ?? false, opts.retryTimeout ?? false)) return result;
    await opts.onRetry?.(result.error || "OCR returned no text", attempt);
    if (opts.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    result = await call();
  }
  return result;
}
