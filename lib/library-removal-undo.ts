import type { SourceRetainerLease } from './source-retainers';

export type LibraryRemovalUndo = (() => Promise<boolean>) & {
  dispose?: () => void;
  beginRun?: () => () => void;
};

/** Keep binary recovery bytes and external paths through the whole UI action. */
export function protectLibraryUndo(lease: SourceRetainerLease, releaseResources: () => void) {
  let offered = true, runs = 0, released = false;
  const retire = () => {
    if (!offered && !runs && !released) { released = true; releaseResources(); }
  };
  return {
    canContinue: () => offered || runs > 0,
    beginRun: () => {
      if (!offered) throw new Error('library-undo-not-offered');
      const endSourceRun = lease.beginRun(); runs++;
      let ended = false;
      return () => { if (!ended) { ended = true; runs--; endSourceRun(); retire(); } };
    },
    dispose: () => { if (offered) { offered = false; lease.dispose(); retire(); } },
  };
}
