-- The same file may sit in more than one slot (Certificate and Transcript).
-- Dedupe stays inside one slot: case + kind + degree level + bytes.
DROP INDEX IF EXISTS "Document_caseId_sha256_key";

CREATE UNIQUE INDEX "Document_caseId_type_degreeLevel_sha256_key"
  ON "Document"("caseId", "type", "degreeLevel", "sha256");
