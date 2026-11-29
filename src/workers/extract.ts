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
    await deleteBlob(documentId).catch(() => undefined);
  }
}

async function callExtractor(
  bytes: Buffer,
  format: DocumentFormat,
  originalName: string,
): Promise<ExtractorResult> {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(bytes)], {
    type: formatToMime(format),
  });
  const filename = originalName.includes(".")
    ? originalName
    : `${originalName}${formatToExt(format)}`;
  form.append("file", blob, filename);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.extractTimeoutMs);
  try {
    const res = await fetch(`${config.extractorUrl}/extract-text`, {
      method: "POST",
      body: form,
      signal: controller.signal,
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
