export type SlotIdentity = {
  type: string;
  degreeLevel: string | null;
  sha256: string;
};

export type SlotDocument = SlotIdentity & {
  status: string;
  text: string | null;
};

function sameIdentity(doc: SlotIdentity, slot: SlotIdentity): boolean {
  return (
    doc.sha256 === slot.sha256 &&
    doc.type === slot.type &&
    (doc.degreeLevel ?? null) === (slot.degreeLevel ?? null)
  );
}

/** A file already stored in this slot. A copy in another slot does not count. */
export function documentInSlot<T extends SlotIdentity>(
  docs: readonly T[],
  slot: SlotIdentity,
): T | null {
  return docs.find((doc) => sameIdentity(doc, slot)) ?? null;
}

/** A stored file whose read failed: uploading it again reads it again. */
export function needsReextract(doc: Pick<SlotDocument, "status" | "text">): boolean {
  return doc.status === "FAILED" || (doc.status === "DONE" && !doc.text?.trim());
}

/** BullMQ keeps finished jobs by id, so a second read needs its own job id. */
export function reextractJobId(documentId: string, now = Date.now()): string {
  return `${documentId}-reread-${now}`;
}

/**
 * The same bytes already read in another slot. The new slot can show Ready
 * by keeping that text, without extracting the file again.
 */
export function readySibling<T extends SlotDocument>(
  docs: readonly T[],
  slot: SlotIdentity,
): T | null {
  return (
    docs.find(
      (doc) =>
        doc.sha256 === slot.sha256 &&
        !sameIdentity(doc, slot) &&
        doc.status === "DONE" &&
        !!doc.text?.trim(),
    ) ?? null
  );
}
