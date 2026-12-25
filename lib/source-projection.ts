import type { FileBridge } from './native-files';
import { NativeSourceError, restoreNativeSources, syncPersistedNativeSources } from './native-sources';
import { mergeOutputSourceManifests, type OutputSourceManifest } from './output-source-manifest';
import type { SourceRetainers } from './source-retainers';

type Lane = <T>(work: () => Promise<T>) => Promise<T>;
type Host = {
  bridge?: FileBridge;
  retainers: SourceRetainers;
  exclusive: Lane;
  prepare(refreshBackups: boolean): Promise<OutputSourceManifest>;
  current(): OutputSourceManifest;
  report(error: unknown): void;
};
function covers(actual: OutputSourceManifest, required: OutputSourceManifest) {
  if (actual.complete && !required.complete) return false;
  const owners = new Map(actual.owners.map(owner => [owner.ownerId, owner]));
  return required.owners.every(owner => {
    const found = owners.get(owner.ownerId);
    return found && owner.paths.every(path => found.paths.some(item => item.kind === path.kind && item.path === path.path)) &&
      owner.unknown.every(reason => found.unknown.includes(reason));
  });
}

/** One business-snapshot admission point; callers of *InExclusive own its lane. */
export class SourceProjection {
  private dirty = false;
  private failure: unknown;
  private confirmed = '';
  private pending?: Promise<void>;
  private sealed = false;
  private unsubscribe?: () => void;

  constructor(private host: Host) {}
  start() { this.unsubscribe ??= this.host.retainers.subscribe(() => this.requestReconcile()); }
  stop() { this.unsubscribe?.(); this.unsubscribe = undefined; }
  private combined(base: OutputSourceManifest) { return mergeOutputSourceManifests([base, this.host.retainers.snapshot()]); }
  private accept(fixed: OutputSourceManifest) {
    const current = this.combined(this.host.current());
    if (!covers(fixed, current)) { this.dirty = true; throw new NativeSourceError('source-roots-changed'); }
    this.confirmed = JSON.stringify(fixed);
    this.dirty = JSON.stringify(current) !== this.confirmed;
    this.failure = undefined;
  }

  async restoreInExclusive() {
    try {
      const fixed = this.combined(await this.host.prepare(true));
      if (this.host.bridge) await restoreNativeSources(this.host.bridge, fixed);
      this.accept(fixed);
    } catch (error) { this.failure = error; this.dirty = true; throw error; }
  }
  async syncInExclusive(owners: readonly string[] = [], refreshBackups = false) {
    try {
      const fixed = this.combined(await this.host.prepare(refreshBackups));
      // A prior failure requires a fresh confirmed intention even if all
      // currently known roots happen to serialize to the same metadata.
      if (this.host.bridge && (owners.length || this.failure || JSON.stringify(fixed) !== this.confirmed))
        await syncPersistedNativeSources(this.host.bridge, fixed, owners);
      this.accept(fixed);
    } catch (error) { this.failure = error; this.dirty = true; throw error; }
  }
  requestReconcile() {
    this.dirty = true;
    if (this.sealed || !this.unsubscribe || this.pending) return;
    const work = this.host.exclusive(async () => { if (this.dirty) await this.syncInExclusive(); });
    this.pending = work;
    void work.catch(error => { this.failure = error; this.host.report(error); }).finally(() => {
      if (this.pending === work) this.pending = undefined;
      // Only a genuine newer root change is continued. Failed intentions wait
      // for explicit recovery or a new source action, never a retry timer.
      if (this.dirty && !this.failure && !this.sealed) this.requestReconcile();
    });
  }
  seal() { this.sealed = true; this.host.retainers.seal(); }
  resume() {
    this.sealed = false; this.host.retainers.resume();
    if (this.dirty && !this.failure) this.requestReconcile();
  }
  async flush(lane: Lane) {
    await this.pending?.catch(() => {});
    await this.host.retainers.drainRuns();
    if (this.failure) throw new NativeSourceError('source-unconfirmed');
    if (this.dirty) await lane(() => this.syncInExclusive());
  }
}
