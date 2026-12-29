import type { OfflineOperation } from "./offline-db";

/** Changes the server refused. A lost connection is retried and is not listed. */
export function rejectedChanges(operations: OfflineOperation[], retryLimit: number) {
  return operations.filter(
    (operation) =>
      operation.status === "REJECTED" ||
      operation.status === "CONFLICT" ||
      operation.status === "BLOCKED" ||
      (operation.status === "FAILED" && operation.retryCount >= retryLimit),
  );
}

/** The server's message without the error code in front of it. */
export function rejectionReason(operation: Pick<OfflineOperation, "lastError">) {
  return (
    (operation.lastError ?? "").replace(/^[A-Z_]+: /, "") || "The server rejected this change."
  );
}
