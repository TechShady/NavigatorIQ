import React, { createContext, useContext, useMemo } from "react";
import type { FilterSegments } from "@dynatrace-sdk/client-query";
import { createDetailQuery } from "./DqlDrillData";
import type { DetailQuery } from "./DqlDrillData";

const SegmentQueryContext = createContext<DetailQuery | null>(null);

export function SegmentQueryProvider({ segments, children }: { segments: FilterSegments; children: React.ReactNode }) {
  const execute = useMemo(() => createDetailQuery(segments), [segments]);
  return <SegmentQueryContext.Provider value={execute}>{children}</SegmentQueryContext.Provider>;
}

export function useDetailQuery(): DetailQuery {
  const execute = useContext(SegmentQueryContext);
  if (!execute) throw new Error("Segment query provider is missing.");
  return execute;
}
