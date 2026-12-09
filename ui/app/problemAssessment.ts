export interface ProblemBucketAssessment {
  index: number;
  count: number;
  beforeScore: number | null;
  afterScore: number | null;
  change: "lower" | "higher" | "unchanged" | "unavailable";
}

export function analyzeProblemBuckets(counts: number[], heatScores: number[]): ProblemBucketAssessment[] {
  // Heat scores omit the final, incomplete timeline bucket.
  const aligned = counts.length === heatScores.length + 1 && heatScores.length > 0;
  return counts.flatMap((count, index) => {
    if (!Number.isFinite(count) || count <= 0) return [];
    const before = aligned && index > 0 ? heatScores[index - 1] : undefined;
    const after = aligned ? heatScores[index + 1] : undefined;
    const beforeScore = typeof before === "number" && Number.isFinite(before) ? before : null;
    const afterScore = typeof after === "number" && Number.isFinite(after) ? after : null;
    const change = beforeScore === null || afterScore === null ? "unavailable"
      : afterScore < beforeScore ? "lower"
        : afterScore > beforeScore ? "higher" : "unchanged";
    return [{ index, count, beforeScore, afterScore, change }];
  });
}
