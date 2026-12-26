export class HistoryScanLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HistoryScanLimitError";
  }
}

export function isScanLimitNotification(notification: { notificationType?: string; message?: string }): boolean {
  return /SCAN[_ -]?LIMIT/i.test(notification.notificationType ?? "")
    || /\b(?:scan(?:ning)? limit|scanLimitGBytes)\b.{0,100}\b(?:exceeded|reached|stopped)\b/i.test(notification.message ?? "")
    || /\b(?:execution|query) was stopped after\b.{0,100}\b(?:data (?:were|was) )?scanned\b/i.test(notification.message ?? "");
}

export function isScanLimitError(error: unknown): boolean {
  if (error instanceof HistoryScanLimitError) return true;
  if (!(error instanceof Error)) return false;
  return /\bscan.?limit\b/i.test(error.message) || /SCAN_LIMIT/i.test(error.message)
    || /\b(?:execution|query) was stopped after\b.{0,200}\bscanned\b/i.test(error.message);
}

export function formatQueryError(error: unknown): string {
  if (isScanLimitError(error)) {
    return "The query hit the Dynatrace scan limit. To remove the limit, set scanLimitGBytes: -1 in your DQL fetch command. Note: this may increase query costs and durations.";
  }
  return error instanceof Error ? error.message : String(error);
}

export async function fetchAdaptiveHistoryChunk<T>(
  chunk: { startMs: number; endMs: number },
  bucketMs: number,
  fetchChunk: (chunk: { startMs: number; endMs: number }) => Promise<T>,
  shouldContinue: () => boolean,
): Promise<T[]> {
  let attempts = 0;
  let lastScanError: HistoryScanLimitError | undefined;
  const maxAttempts = 2 * ((chunk.endMs - chunk.startMs) / bucketMs) - 1;
  const load = async (window: { startMs: number; endMs: number }): Promise<T[]> => {
    if (!shouldContinue()) throw new Error("History request canceled.");
    if (attempts >= maxAttempts)
      throw new Error(`${lastScanError?.message ?? "The scan limit was reached."} The history chunk retry limit was reached; a complete simulation cannot be produced.`);
    attempts++;
    try {
      const result = await fetchChunk(window);
      if (!shouldContinue()) throw new Error("History request canceled.");
      return [result];
    } catch (error) {
      if (!shouldContinue()) throw new Error("History request canceled.");
      if (!(error instanceof HistoryScanLimitError)) throw error;
      lastScanError = error;
      const buckets = (window.endMs - window.startMs) / bucketMs;
      if (buckets <= 1)
        throw new Error(`${error.message} The scan limit was still reached for a single history bucket; a complete simulation cannot be produced.`);
      if (attempts + 2 > maxAttempts)
        throw new Error(`${error.message} The history chunk retry limit was reached; a complete simulation cannot be produced.`);
      const middle = window.startMs + Math.floor(buckets / 2) * bucketMs;
      const first = await load({ startMs: window.startMs, endMs: middle });
      const second = await load({ startMs: middle, endMs: window.endMs });
      return [...first, ...second];
    }
  };
  return load(chunk);
}
