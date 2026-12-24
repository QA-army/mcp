/** Redact bearer tokens and signed storage URLs before bounding, so a cut never exposes part of one. */
export function sanitizeSafeText(input: string, maxLen: number): string {
  return input
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/https?:\/\/[^\s?#]+[?#]\S*?(?:X-Amz-|X-Goog-|Key-Pair-Id=|Signature=|sig=)\S*/gi, "[REDACTED_SIGNED_URL]")
    .slice(0, maxLen);
}
