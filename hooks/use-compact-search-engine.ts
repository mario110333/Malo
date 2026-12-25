import { useEffect, useRef, useState } from 'react';
import {
  CompactSearchClient, sameSearchTargets,
  type MatchOptions, type SearchTarget, type SearchEngineState,
} from '@/lib/compact-search';

type Job = { targets: SearchTarget[]; query: string; options: MatchOptions; enabled: boolean; generation: number };
type Completed = { job: Job; state: SearchEngineState };
const EMPTY: SearchEngineState = { results: [], pending: false, error: null };

function sameJob(first: Job | undefined, second: Job) {
  return !!first && first.query === second.query && first.enabled === second.enabled && first.generation === second.generation &&
    first.options.caseSensitive === second.options.caseSensitive && first.options.wholeWord === second.options.wholeWord &&
    first.options.regexp === second.options.regexp && sameSearchTargets(first.targets, second.targets);
}

export function useCompactSearchEngine(targets: SearchTarget[], query: string, options: MatchOptions, enabled: boolean) {
  const client = useRef<CompactSearchClient | null>(null);
  const requested = useRef<Job | undefined>(undefined);
  const [completed, setCompleted] = useState<Completed | null>(null);
  const [generation, setGeneration] = useState(0);
  const job: Job = { targets, query, options, enabled, generation };

  useEffect(() => () => { client.current?.stop(); client.current = null; requested.current = undefined; }, []);
  useEffect(() => {
    const next: Job = { targets, query, options: { ...options }, enabled, generation };
    if (sameJob(requested.current, next)) return;
    if (requested.current && requested.current.generation !== generation) client.current?.stop();
    requested.current = next;
    if (!enabled || query === '') {
      client.current?.stop();
      queueMicrotask(() => { if (requested.current === next) setCompleted(null); });
      return;
    }
    client.current ??= new CompactSearchClient();
    client.current.search(targets, query, options, state => setCompleted({ job: next, state }));
  }, [targets, query, options, enabled, generation]);

  // A changed input cannot display the preceding request's count for one render.
  const state = !enabled || query === '' ? EMPTY
    : sameJob(completed?.job, job) ? completed!.state
      : { results: [], pending: true, error: null };
  return { ...state, retry: () => setGeneration(value => value + 1) };
}
