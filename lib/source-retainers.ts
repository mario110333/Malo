import { mergeOutputSourceManifests, type OutputSourceManifest } from './output-source-manifest';

export type SourceRetainerLease = {
  readonly id: string;
  beginRun(): () => void;
  dispose(): void;
};
export type SourceRetainerSnapshot = OutputSourceManifest & { revision: number };

/** Page/library scoped metadata. Capture is provisional until a sync confirms it. */
export class SourceRetainers {
  private entries = new Map<string, { reason: 'undo' | 'editor'; projection: OutputSourceManifest; offered: boolean; running: number }>();
  private listeners = new Set<() => void>();
  private revision = 0;
  private closed = false;
  private runWaiters = new Set<() => void>();

  capture(reason: 'undo' | 'editor', projection: OutputSourceManifest): SourceRetainerLease {
    if (this.closed) throw new Error('source-retainers-closed');
    if (reason !== 'undo' && reason !== 'editor') throw new Error('source-retainer-reason');
    const fixed = mergeOutputSourceManifests([projection]);
    // Check the combined cap before changing any existing holder.
    mergeOutputSourceManifests([...this.entries.values()].map(item => item.projection).concat(fixed));
    const id = crypto.randomUUID(), entry = { reason, projection: fixed, offered: true, running: 0 };
    this.entries.set(id, entry); this.changed();
    const retire = () => {
      if (!entry.offered && entry.running === 0 && this.entries.get(id) === entry) {
        this.entries.delete(id); this.changed();
      }
    };
    return { id,
      beginRun: () => {
        if (!entry.offered || this.closed) throw new Error('source-retainer-not-offered');
        entry.running++;
        let ended = false;
        return () => {
          if (!ended) {
            ended = true; entry.running--; retire();
            if (!this.hasRuns()) { for (const resolve of this.runWaiters) resolve(); this.runWaiters.clear(); }
          }
        };
      },
      dispose: () => { if (entry.offered) { entry.offered = false; retire(); } },
    };
  }

  snapshot(): SourceRetainerSnapshot {
    return { ...mergeOutputSourceManifests([...this.entries.values()].map(item => item.projection)), revision: this.revision };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  private changed() {
    this.revision++;
    for (const listener of this.listeners) {
      try { listener(); }
      catch { /* Provisional ownership remains; explicit reconciliation reads it. */ }
    }
  }
  // Close admission without pretending a running asynchronous undo has ended.
  seal() { this.closed = true; }
  resume() { this.closed = false; }
  hasRuns() { return [...this.entries.values()].some(item => item.running > 0); }
  drainRuns(): Promise<void> {
    return this.hasRuns() ? new Promise(resolve => { this.runWaiters.add(resolve); }) : Promise.resolve();
  }
}
