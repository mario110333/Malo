import { createElement, useEffect, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useLibraryPanelFeedback, type LibraryPanelFeedback } from '../../components/use-library-panel-feedback';
import { protectLibraryUndo } from '../../lib/library-removal-undo';
import { SourceRetainers } from '../../lib/source-retainers';

type Outcome = 'success' | 'false' | 'throw';
const binaryBytes = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
};

export async function mountSourceRetainerFeedback() {
  const retainers = new SourceRetainers();
  const records = new Map<string, {
    id: string; ownerId: string; starts: number; finishes: number; pinStarts: number; pinEnds: number;
    disposeCalls: number; releases: number; binary?: Blob;
    beforeAwait: { pinned: boolean; owners: string[]; bytes: number }[];
    gates: { authorization: ReturnType<typeof deferred<void>>; restore: ReturnType<typeof deferred<Outcome>> }[];
    protection: ReturnType<typeof protectLibraryUndo>; run: () => Promise<boolean>;
  }>();
  const events: { action: string; stage: string; owners: string[]; releases: number; pinned: boolean }[] = [];
  const jobs = new Set<Promise<void>>();
  let latest: LibraryPanelFeedback | undefined;
  let mounted = false, unmounted = false, dismissals = 0;
  const ready = deferred<void>();
  const root = createRoot(document.getElementById('root')!);
  const owners = () => retainers.snapshot().owners.map(owner => owner.ownerId);
  const log = (id: string, stage: string) => events.push({ action: id, stage, owners: owners(),
    releases: records.get(id)!.releases, pinned: retainers.hasRuns() });
  const invoke = (count = 1) => {
    if (!latest) throw new Error('fixture-not-mounted');
    const callback = latest.undoNow;
    for (let index = 0; index < count; index++) {
      const job = callback(); jobs.add(job);
      void job.finally(() => jobs.delete(job));
    }
  };
  function Harness() {
    const local = { dismiss: () => { dismissals++; } };
    const feedback = useLibraryPanelFeedback({ local, t: (key: string) => key } as unknown as Parameters<typeof useLibraryPanelFeedback>[0]);
    useLayoutEffect(() => { latest = feedback; });
    useEffect(() => { mounted = true; ready.resolve(); return () => { mounted = false; }; }, []);
    return createElement('main', {},
      createElement('h1', {}, '隔离撤销 Hook 验收'),
      createElement('output', { 'data-testid': 'feedback' }, feedback.feedback),
      createElement('button', { disabled: !feedback.undo || feedback.removeBusy, onClick: () => invoke() }, '撤销'),
      createElement('output', { 'data-testid': 'busy' }, String(feedback.removeBusy)),
    );
  }
  flushSync(() => root.render(createElement(Harness)));
  await ready.promise;

  const api = {
    install(id: string, options: { held?: boolean; outcomes?: Outcome[] } = {}) {
      if (records.has(id)) throw new Error('fixture-duplicate-action');
      const ownerId = 'undo:' + id;
      const lease = retainers.capture('undo', { owners: [{ ownerId, paths: [
        { ref: 'document', kind: 'document', path: 'D:/isolated-feedback/human.md' },
        { ref: 'image', kind: 'asset', path: 'D:/isolated-feedback/recovery.png' },
      ], unknown: [] }], complete: true });
      const record = {
        id, ownerId, starts: 0, finishes: 0, pinStarts: 0, pinEnds: 0, disposeCalls: 0, releases: 0,
        binary: new Blob([new Uint8Array(binaryBytes)], { type: 'application/octet-stream' }) as Blob | undefined,
        beforeAwait: [] as { pinned: boolean; owners: string[]; bytes: number }[],
        gates: [] as { authorization: ReturnType<typeof deferred<void>>; restore: ReturnType<typeof deferred<Outcome>> }[],
        protection: protectLibraryUndo(lease, () => { record.releases++; record.binary = undefined; }),
        run: async (): Promise<boolean> => {
          const attempt = record.starts++;
          const gate = { authorization: deferred<void>(), restore: deferred<Outcome>() }; record.gates.push(gate);
          record.beforeAwait.push({ pinned: retainers.hasRuns(), owners: owners(), bytes: record.binary?.size ?? 0 });
          log(id, 'before-first-await');
          if (!options.held) {
            gate.authorization.resolve(); gate.restore.resolve(options.outcomes?.[attempt] ?? 'success');
          }
          try {
            await gate.authorization.promise;
            log(id, 'authorization-finished');
            if (!record.protection.canContinue()) throw new Error('fixture-lost-run-protection');
            const result = await gate.restore.promise;
            if (result === 'throw') throw new Error('fixture-restore-failed');
            return result !== 'false';
          } finally { record.finishes++; log(id, 'run-finished'); }
        },
      };
      records.set(id, record);
      const beginRun = () => {
        const end = record.protection.beginRun(); record.pinStarts++; log(id, 'pin-started');
        return () => { end(); record.pinEnds++; log(id, 'pin-ended'); };
      };
      const dispose = () => { record.disposeCalls++; record.protection.dispose(); log(id, 'offer-disposed'); };
      flushSync(() => latest!.remember(record.run, '完成:' + id, dispose, beginRun));
    },
    invoke,
    authorize(id: string) { records.get(id)!.gates.at(-1)!.authorization.resolve(); },
    finish(id: string, result: Outcome = 'success') { records.get(id)!.gates.at(-1)!.restore.resolve(result); },
    async idle() { while (jobs.size) await Promise.allSettled(jobs); },
    async bytes(id: string) { const blob = records.get(id)?.binary; return blob ? [...new Uint8Array(await blob.arrayBuffer())] : []; },
    unmount() { if (!unmounted) { unmounted = true; flushSync(() => root.unmount()); } },
    snapshot() {
      const undo = latest?.undo;
      const currentAction = mounted && undo ? [...records.values()].find(record => record.run === undo.run)?.id : null;
      return { mounted, feedback: latest?.feedback ?? '', undo: currentAction ?? null, busy: mounted && latest?.removeBusy,
        dismissals, pendingJobs: jobs.size, sources: retainers.snapshot(), hasRuns: retainers.hasRuns(),
        actions: Object.fromEntries([...records].map(([id, record]) => [id, { starts: record.starts, finishes: record.finishes,
          pinStarts: record.pinStarts, pinEnds: record.pinEnds, disposeCalls: record.disposeCalls, releases: record.releases,
          binarySize: record.binary?.size ?? 0, beforeAwait: structuredClone(record.beforeAwait), canContinue: record.protection.canContinue() }])),
        events: structuredClone(events) };
    },
    async close() {
      api.unmount();
      for (const record of records.values()) for (const gate of record.gates) {
        gate.authorization.resolve(); gate.restore.resolve('success');
      }
      await api.idle();
      for (const record of records.values()) record.protection.dispose();
      retainers.seal(); await retainers.drainRuns();
      return api.snapshot();
    },
  };
  return api;
}

export type SourceRetainerFeedbackHarness = Awaited<ReturnType<typeof mountSourceRetainerFeedback>>;
declare global { interface Window { sourceRetainerFeedback?: SourceRetainerFeedbackHarness } }
