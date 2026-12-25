import { openOriginalSource, type OriginalSource } from './original-source';
import type { SourceVersion } from './document-intelligence';
import { sameOriginalVersion } from './structured-proofreading';

/** Serialize release/open so rapid source changes never accumulate PDF workers. */
export function createOriginalSourceSession() {
  let generation = 0,
    current: OriginalSource | null = null,
    controller: AbortController | null = null;
  let pending: Promise<unknown> = Promise.resolve();
  return {
    open(
      bytes: Blob,
      version: SourceVersion,
      name: string,
    ): Promise<OriginalSource | null> {
      controller?.abort();
      const request = ++generation,
        next = new AbortController();
      controller = next;
      const result = pending
        .catch(() => {})
        .then(async () => {
          const old = current;
          current = null;
          if (old) await old.dispose();
          if (request !== generation || next.signal.aborted) return null;
          const original = await openOriginalSource(bytes, {
            sourceId: version.sourceId,
            name,
            signal: next.signal,
          });
          if (
            request !== generation ||
            next.signal.aborted ||
            !sameOriginalVersion(version, original.source)
          ) {
            await original.dispose();
            if (request === generation && !next.signal.aborted)
              throw new Error('original-source-version-mismatch');
            return null;
          }
          current = original;
          return original;
        });
      pending = result;
      return result;
    },
    close() {
      controller?.abort();
      ++generation;
      const result = pending
        .catch(() => {})
        .then(async () => {
          const old = current;
          current = null;
          if (old) await old.dispose();
        });
      pending = result;
      return result;
    },
  };
}
