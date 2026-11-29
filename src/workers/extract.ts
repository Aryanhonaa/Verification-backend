import { File } from "node:buffer";
import { Agent, FormData, fetch as undiciFetch } from "undici";
import { config } from "../config.js";
import { deleteBlob, loadBlob } from "../lib/blob.js";
import { formatToExt, formatToMime } from "../lib/formats.js";
import { prisma } from "../lib/prisma.js";
import { correctOcrEducationText } from "../parse/ocrCorrect.js";
import { ensureClientNameFromCv } from "../lib/clientName.js";
import type { DocumentFormat } from "@prisma/client";
import { LATERAL_FIELD, priorStudyDocumentIds } from "../assess/lateralEntry.js";
import { extractWithRetry } from "./extractRetry.js";

export type ExtractorResult = {
  ok: boolean;
  raw_text?: string;
  method?: string;
  ocr_confidence?: number | null;
  warnings?: string[];
  error?: string;
};

export async function processExtractJob(documentId: string): Promise<void> {
  const doc = await prisma.document.findUnique({ where: { id: documentId } });
  if (!doc) return;

  await prisma.document.update({
    where: { id: documentId },
    data: { status: "EXTRACTING", error: null },
  });

  let bytes: Buffer | null = null;
  let done = false;
  try {
    bytes = await loadBlob(documentId);
    if (!bytes) {
      await prisma.document.update({
        where: { id: documentId },
        data: {
          status: "FAILED",
          error: "please re-upload",
        },
      });
      return;
    }

    const fileBytes = bytes;
    const result = await extractWithRetry(
      () => callExtractor(fileBytes, doc.format, doc.originalName),
      {
        retries: 1,
        delayMs: 5000,
        scanned: doc.format !== "DOCX",
        onRetry: async (error) => {
          console.warn(`[extract] doc=${documentId} ${error} — retrying once`);
          // Fresh updatedAt so the stuck-extract cleanup leaves the retry alone.
          await prisma.document.update({
            where: { id: documentId },
            data: { status: "EXTRACTING", error: null },
          });
        },
      },
    );
    if (!result.ok || !(result.raw_text ?? "").trim()) {
      await prisma.document.update({
        where: { id: documentId },
        data: {
          status: "FAILED",
          error: result.error ?? "Extraction produced no text",
          text: result.raw_text ?? null,
          extractionMethod: result.method ?? null,
          ocrConfidence:
            result.ocr_confidence != null ? result.ocr_confidence : null,
        },
      });
      return;
    }

    // Per-page OCR warnings from the extractor (e.g. a page read with low
    // confidence or skipped) are kept in the worker log.
    for (const w of result.warnings ?? []) {
      console.warn(`[extract] doc=${documentId} warning: ${w}`);
    }

    const { text: cleaned } = correctOcrEducationText(
      result.raw_text ?? "",
      documentId,
    );

    await prisma.document.update({
      where: { id: documentId },
      data: {
        status: "DONE",
        text: cleaned,
        extractionMethod: result.method ?? "unknown",
        ocrConfidence:
          result.ocr_confidence != null ? result.ocr_confidence : null,
        error: null,
      },
    });
    done = true;

    // An earlier study's transcript (lateral entry) does not change the reads.
    if (!(await isPriorStudyDoc(doc.caseId, documentId))) {
      await markReadsStale(doc.caseId);
    }

    // Clients page name from CV or transcript/certificate OCR text (no LLM).
    if (doc.type === "CV" || doc.type === "TRANSCRIPT" || doc.type === "CERTIFICATE") {
      await ensureClientNameFromCv(doc.caseId);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.document.update({
      where: { id: documentId },
      data: { status: "FAILED", error: message },
    });
    throw err;
  } finally {
    // Keep the bytes when the read failed so Retry can queue it again.
    if (done) await deleteBlob(documentId).catch(() => undefined);
  }
}

/** Wait for the extractor's own response. The default 5-minute header timeout was aborting OCR and the retry then filled the only worker slots. */
function extractorDispatcher(): Agent {
  const ms = config.extractTimeoutMs;
  return new Agent({ headersTimeout: ms, bodyTimeout: ms, connectTimeout: 30_000 });
}

let dispatcher: Agent | null = null;

async function callExtractor(
  bytes: Buffer,
  format: DocumentFormat,
  originalName: string,
): Promise<ExtractorResult> {
  const filename = originalName.includes(".")
    ? originalName
    : `${originalName}${formatToExt(format)}`;
  const form = new FormData();
  form.append(
    "file",
    new File([new Uint8Array(bytes)], filename, { type: formatToMime(format) }),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.extractTimeoutMs);
  try {
    dispatcher ??= extractorDispatcher();
    const res = await undiciFetch(`${config.extractorUrl}/extract-text`, {
      method: "POST",
      body: form,
      signal: controller.signal,
      dispatcher,
    });
    const body = await res.text();
    let json: ExtractorResult & { error?: string };
    try {
      json = JSON.parse(body) as ExtractorResult & { error?: string };
    } catch {
      return { ok: false, error: `Extractor HTTP ${res.status}` };
    }
    if (!res.ok) {
      return {
        ok: false,
        error: json.error ?? `Extractor HTTP ${res.status}`,
      };
    }
    return json;
  } catch (err) {
    const cause =
      err instanceof Error && err.cause && typeof err.cause === "object"
        ? (err.cause as { code?: string; message?: string })
        : null;
    const message =
      err instanceof Error && err.name === "AbortError"
        ? "Extraction timed out"
        : err instanceof Error
          ? cause?.code || cause?.message
            ? `${err.message} (${cause.code ?? cause.message})`
            : err.message
          : String(err);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

async function isPriorStudyDoc(caseId: string, documentId: string): Promise<boolean> {
  const lateral = await prisma.fieldSource.findMany({
    where: { caseId, field: LATERAL_FIELD },
  });
  return priorStudyDocumentIds(lateral).has(documentId);
}

export async function markReadsStale(caseId: string): Promise<void> {
  await prisma.readJob.updateMany({
    where: { caseId, stale: false },
    data: { stale: true },
  });
}
