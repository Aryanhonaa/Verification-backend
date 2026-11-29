import { Worker } from "bullmq";
import { config } from "./config.js";
import {
  EXTRACT_OCR_QUEUE,
  EXTRACT_QUEUE,
  redisConnection,
  closeQueues,
} from "./lib/queues.js";
import { prisma } from "./lib/prisma.js";
import { closeRedis } from "./lib/redis.js";
import {
  clearOrphanExtractJobs,
  failStuckExtractions,
  resetExtractBacklog,
} from "./workers/cleanup.js";
import { processFastExtractJob, processOcrExtractJob } from "./workers/extract.js";

async function main() {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  const connection = redisConnection();

  try {
    const cleared = await clearOrphanExtractJobs();
    console.log(
      `[extract] queue on boot waiting=${cleared.counts.waiting ?? 0} ` +
        `active=${cleared.counts.active ?? 0} delayed=${cleared.counts.delayed ?? 0} ` +
        `failed=${cleared.counts.failed ?? 0} orphansRemoved=${cleared.removed}`,
    );
    const requeued = await resetExtractBacklog();
    if (requeued > 0) {
      console.log(`[extract] requeued ${requeued} documents still Processing`);
    }
    const stuck = await failStuckExtractions();
    if (stuck > 0) console.log(`[cleanup] marked ${stuck} stuck extractions failed on boot`);
  } catch (err) {
    console.error("[extract] boot cleanup failed:", err);
  }

  const workerOptions = {
    connection,
    lockDuration: 120_000,
    stalledInterval: 30_000,
    maxStalledCount: 2,
  };
  const extractWorker = new Worker(
    EXTRACT_QUEUE,
    async (job) => {
      const documentId = String(
        (job.data as { documentId?: string }).documentId ?? job.id,
      );
      await processFastExtractJob(documentId);
    },
    { ...workerOptions, concurrency: config.extractConcurrency },
  );
  const ocrWorker = new Worker(
    EXTRACT_OCR_QUEUE,
    async (job) => {
      const documentId = String(
        (job.data as { documentId?: string }).documentId ?? job.id,
      );
      await processOcrExtractJob(documentId);
    },
    { ...workerOptions, concurrency: config.ocrConcurrency },
  );

  extractWorker.on("failed", (job, err) => {
    console.error(`[extract] failed ${job?.id}:`, err.message);
  });
  ocrWorker.on("failed", (job, err) => {
    console.error(`[extract-ocr] failed ${job?.id}:`, err.message);
  });

  console.log(
    `Extract worker started (text concurrency=${config.extractConcurrency}, ocr concurrency=${config.ocrConcurrency}).`,
  );

  const cleanupTimer = setInterval(() => {
    failStuckExtractions()
      .then((n) => {
        if (n > 0) console.log(`[cleanup] marked ${n} stuck extractions failed`);
      })
      .catch((err) => console.error("[cleanup]", err));
  }, 60_000);

  const shutdown = async () => {
    clearInterval(cleanupTimer);
    await extractWorker.close();
    await ocrWorker.close();
    await closeQueues();
    await closeRedis();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
