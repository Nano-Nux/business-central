import { randomUuid } from "./random-uuid";

const REMEMBER_FOR = 15 * 60 * 1000;
const attempts = new Map<string, { key: string; at: number }>();

/**
 * One key for one intended payment or refund. Pressing the button again after an
 * unclear reply sends the same key, so the server returns the saved record
 * instead of taking the money twice.
 */
export async function withAttemptKey<T>(
  action: string,
  request: unknown,
  send: (key: string) => Promise<T>,
): Promise<T> {
  const name = `${action}:${JSON.stringify(request)}`;
  const now = Date.now();
  const known = attempts.get(name);
  const attempt = known && now - known.at < REMEMBER_FOR ? known : { key: randomUuid(), at: now };
  attempts.set(name, attempt);
  try {
    const result = await send(attempt.key);
    attempts.delete(name);
    return result;
  } catch (error) {
    if (!isUnclearResult(error)) attempts.delete(name);
    throw error;
  }
}

/** True when the server may have saved the change although no answer arrived. */
export function isUnclearResult(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (error.name === "NetworkUnavailableError") return true;
  const status = (error as { status?: number }).status;
  return status !== undefined && status >= 500;
}

/** True when the server itself could not be reached, for example during an update. */
export function isServerUnreachable(error: unknown) {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "NetworkUnavailableError" ||
    [502, 503, 504].includes((error as { status?: number }).status ?? 0)
  );
}
