import { config } from "../config.js";
import { loadBlob } from "../lib/blob.js";
import { reextractJobId } from "../lib/documentSlot.js";
import { prisma } from "../lib/prisma.js";
import { getExtractQueue, getOcrQueue } from "../lib/queues.js";

export const STUCK_EXTRACT_ERROR =
  "Extraction took too long and was stopped. Use Retry, or upload the file again if Retry says it expired.";

export async function failStuckExtractions(): Promise<number> {
  const cutoff = new Date(
    Date.now() - config.stuckExtractMinutes * 60 * 1000,
  );
  // EXTRACTING: worker started but never finished. QUEUED: never picked up
  // (worker down / stalled jobs left active after a restart).
  const result = await prisma.document.updateMany({
    where: {
      status: { in: ["EXTRACTING", "QUEUED"] },
      // From upload, not from the last OCR write. Starting a scan refreshes
      // updatedAt and was hiding files that had already waited 10 minutes.
      createdAt: { lt: cutoff },
    },
    data: {
      status: "FAILED",
      error: STUCK_EXTRACT_ERROR,
    },
  });
  return result.count;
}

/**
 * Drop BullMQ jobs that are still "active" or "waiting" for a document that
 * is already DONE / FAILED, and promote stalled locks left by a prior
 * worker restart. Safe to run on every worker boot.
 */
export async function clearOrphanExtractJobs(): Promise<{
  removed: number;
  counts: Record<string, number>;
}> {
  const queue = getExtractQueue();
  await queue.promoteJobs().catch(() => undefined);
  const counts = await queue.getJobCounts(
    "waiting",
    "active",
    "delayed",
    "failed",
    "completed",
  );
  const jobs = await queue.getJobs(["waiting", "active", "delayed"]);
  let removed = 0;
  for (const job of jobs) {
    const documentId = String(
      (job.data as { documentId?: string } | undefined)?.documentId ?? job.id ?? "",
    );
    if (!documentId) continue;
    const doc = await prisma.document.findUnique({
      where: { id: documentId },
      select: { status: true },
    });
    if (!doc || doc.status === "DONE" || doc.status === "FAILED") {
      await job.remove().catch(() => undefined);
      removed += 1;
    }
  }
  return { removed, counts };
}

/**
 * Drop every extract job, including ones still locked by the previous worker,
 * then queue each document that is still Processing. Runs once on boot,
 * before this process starts taking jobs.
 */
export async function resetExtractBacklog(): Promise<number> {
  await getExtractQueue().obliterate({ force: true }).catch(() => undefined);
  await getOcrQueue().obliterate({ force: true }).catch(() => undefined);
  const docs = await prisma.document.findMany({
    where: { status: { in: ["QUEUED", "EXTRACTING"] } },
    select: { id: true },
  });
  let n = 0;
  for (const doc of docs) {
    const blob = await loadBlob(doc.id);
    if (!blob) continue;
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: "QUEUED", error: null },
    });
    await getExtractQueue().add(
      "extract",
      { documentId: doc.id },
      { jobId: doc.id },
    );
    n += 1;
  }
  return n;
}

/**
 * A document left QUEUED or EXTRACTING with no waiting job (the previous
 * worker died holding the lock). Queue a fresh job when the file is still
 * in Redis. Documents that already have a waiting job are left for the worker.
 */
export async function requeueAbandonedExtractions(): Promise<number> {
  const queue = getExtractQueue();
  const pending = await queue.getJobs(["waiting", "delayed"]);
  const pendingIds = new Set(
    pending
      .map((job) =>
        String((job.data as { documentId?: string } | undefined)?.documentId ?? ""),
      )
      .filter(Boolean),
  );
  if (pendingIds.size) {
    // The new worker is about to run these. Restart the 10-minute clock so
    // boot does not fail a file that has been waiting behind a stuck OCR.
    await prisma.document.updateMany({
      where: {
        id: { in: [...pendingIds] },
        status: { in: ["QUEUED", "EXTRACTING"] },
      },
      data: { status: "QUEUED", error: null },
    });
  }
  const docs = await prisma.document.findMany({
    where: { status: { in: ["QUEUED", "EXTRACTING"] } },
    select: { id: true },
  });
  let n = 0;
  for (const doc of docs) {
    if (pendingIds.has(doc.id)) continue;
    const blob = await loadBlob(doc.id);
    if (!blob) continue;
    await prisma.document.update({
      where: { id: doc.id },
      data: { status: "QUEUED", error: null },
    });
    await queue.add(
      "extract",
      { documentId: doc.id },
      { jobId: reextractJobId(doc.id) },
    );
    n += 1;
  }
  return n;
}
