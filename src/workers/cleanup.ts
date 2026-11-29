import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { getExtractQueue } from "../lib/queues.js";

export async function failStuckExtractions(): Promise<number> {
  const cutoff = new Date(
    Date.now() - config.stuckExtractMinutes * 60 * 1000,
  );
  // EXTRACTING: worker started but never finished. QUEUED: never picked up
  // (worker down / stalled jobs left active after a restart).
  const result = await prisma.document.updateMany({
    where: {
      status: { in: ["EXTRACTING", "QUEUED"] },
      updatedAt: { lt: cutoff },
    },
    data: {
      status: "FAILED",
      error: "Extraction timed out — please re-upload",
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
