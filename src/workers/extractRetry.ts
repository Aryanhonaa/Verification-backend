export type ExtractAttempt = { ok: boolean; error?: string };

/**
 * A dropped connection or a busy extractor (large scanned PDFs on CPU OCR):
 * worth one more try. Our own timeout and a file the extractor cannot read
 * fail straight away.
 */
export function isTransientExtractError(message: string | null | undefined): boolean {
  if (!message) return false;
  if (/extraction timed out/i.test(message)) return false;
  return /fetch failed|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR|socket|other side closed|terminated|Extractor HTTP 5\d\d/i.test(
    message,
  );
}

/** Run the extractor; after a transient failure wait, then try once more. */
export async function extractWithRetry<T extends ExtractAttempt>(
  call: () => Promise<T>,
  opts: {
    retries?: number;
    delayMs?: number;
    onRetry?: (error: string, attempt: number) => Promise<void> | void;
  } = {},
): Promise<T> {
  const retries = opts.retries ?? 1;
  let result = await call();
  for (let attempt = 1; attempt <= retries; attempt++) {
    if (result.ok || !isTransientExtractError(result.error)) return result;
    await opts.onRetry?.(result.error ?? "", attempt);
    if (opts.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    result = await call();
  }
  return result;
}
