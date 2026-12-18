import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSetUserAppState, useUserAppState } from "@dynatrace-sdk/react-hooks";
import { fetchDeepDiveSeriesRange } from "./DeepDiveData";
import { useDetailQuery } from "./SegmentQueryContext";
import { parseSavedWatchpoints, summarizeWatchpoint, watchpointRange } from "../watchpoints";
import type { SavedWatchpoint, WatchpointEvaluation } from "../watchpoints";
import type { InvestigationHistory } from "../investigateNext";

const STATE_KEY = "iq-watchpoints-v1";

type Evaluation = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; result: WatchpointEvaluation };

interface WatchpointContextValue {
  persona: string;
  items: SavedWatchpoint[];
  loading: boolean;
  error: string | null;
  evaluations: Record<string, Evaluation>;
  investigation: { key: string; history: InvestigationHistory[] } | null;
  recordInvestigation: (key: string, history: InvestigationHistory[]) => void;
  save: (item: SavedWatchpoint) => Promise<void>;
  remove: (ids: string[]) => Promise<void>;
}

const WatchpointContext = createContext<WatchpointContextValue | null>(null);

export function useWatchpoints() {
  return useContext(WatchpointContext);
}

export function WatchpointProvider({ persona, refreshSeed, children }: { persona: string; refreshSeed: number; children: React.ReactNode }) {
  const executeDetail = useDetailQuery();
  const saved = useUserAppState({ key: STATE_KEY });
  const refetchSaved = saved.refetch;
  const { execute } = useSetUserAppState();
  const [items, setItems] = useState<SavedWatchpoint[]>([]);
  const [initialized, setInitialized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [evaluations, setEvaluations] = useState<Record<string, Evaluation>>({});
  const [investigation, setInvestigation] = useState<{ key: string; history: InvestigationHistory[] } | null>(null);
  const readyRef = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (readyRef.current) return;
    if (!saved.isSuccess && !(saved.isError && saved.errorDetails?.code === 404)) {
      if (saved.isError) setError(`Could not load watchpoints: ${saved.error?.message ?? "State access failed."}`);
      return;
    }
    try {
      const loaded = parseSavedWatchpoints(saved.data?.value);
      setItems(loaded);
      setError(null);
      readyRef.current = true;
      setInitialized(true);
    } catch (reason) {
      setError(`Could not load watchpoints: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }, [saved.data?.value, saved.isSuccess, saved.isError, saved.errorDetails, saved.error]);

  const update = useCallback((change: (current: SavedWatchpoint[]) => SavedWatchpoint[]) => {
    const operation = queue.current.then(async () => {
      if (!readyRef.current) throw new Error("Watchpoints are not loaded; no changes were saved.");
      let latest: SavedWatchpoint[];
      try {
        const state = await refetchSaved();
        latest = parseSavedWatchpoints(state.value);
      } catch (reason) {
        const body = reason instanceof Error && "body" in reason ? reason.body : undefined;
        const notFound = typeof body === "object" && body !== null && "error" in body
          && typeof body.error === "object" && body.error !== null && "code" in body.error && body.error.code === 404;
        if (!notFound) throw reason;
        latest = [];
      }
      const next = change(latest);
      await execute({ key: STATE_KEY, body: { value: JSON.stringify(next) } });
      setItems(next);
    });
    queue.current = operation.catch(() => {});
    return operation;
  }, [execute, refetchSaved]);

  const save = useCallback((item: SavedWatchpoint) => update(current => [...current, item]), [update]);
  const remove = useCallback((ids: string[]) => update(current => current.filter(item => !ids.includes(item.id))), [update]);
  const recordInvestigation = useCallback((key: string, history: InvestigationHistory[]) => {
    setInvestigation(current => current?.key === key && JSON.stringify(current.history) === JSON.stringify(history) ? current : { key, history });
  }, []);

  useEffect(() => { setInvestigation(null); }, [persona, refreshSeed]);

  useEffect(() => {
    if (!initialized) return;
    let active = true;
    const relevant = items.filter(item => item.persona === persona);
    const pending: Record<string, Evaluation> = {};
    for (const item of relevant) pending[item.id] = { status: "loading" };
    setEvaluations(pending);
    async function run() {
      for (const item of relevant) {
        if (!active) return;
        try {
          const { startMs, endMs } = watchpointRange(item, Date.now());
          let result: WatchpointEvaluation;
          if (endMs <= startMs || endMs - startMs < (item.lookback + 1) * item.bucketMs) {
            result = { status: "insufficient", startMs, endMs, total: 0, alarms: 0, spikes: 0, hits: 0, possibleWindows: 0, precision: null, recall: null, lift: null };
          } else {
            const history = await fetchDeepDiveSeriesRange([item.primary, item.indicator], item.target, startMs, endMs, item.bucketMs, true, 1400, () => active, false, executeDetail);
            if (history.errors.length || history.series.length !== 2)
              throw new Error(history.errors.join("; ") || "Both metric histories are required.");
            result = summarizeWatchpoint(item, history.series[0], history.series[1], startMs, endMs);
          }
          if (active) setEvaluations(current => ({ ...current, [item.id]: { status: "ready", result } }));
        } catch (reason) {
          if (active) setEvaluations(current => ({ ...current, [item.id]: { status: "error", message: reason instanceof Error ? reason.message : String(reason) } }));
        }
      }
    }
    void run();
    return () => { active = false; };
  }, [initialized, items, persona, refreshSeed, executeDetail]);

  return <WatchpointContext.Provider value={{ persona, items, loading: !initialized && !error, error, evaluations, investigation, recordInvestigation, save, remove }}>{children}</WatchpointContext.Provider>;
}
