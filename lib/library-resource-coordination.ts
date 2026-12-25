type SharedProtection = { release: () => void; done: Promise<void> };
type PageProtection = {
  name: string;
  manager: LockManager;
  holders: number;
  reliable: boolean;
  shared?: SharedProtection;
  acquiring?: Promise<void>;
  releasing?: Promise<void>;
  paused?: Promise<void>;
};
const pages = new Map<string, PageProtection>();
function lockManager(): LockManager | undefined {
  try {
    return typeof navigator !== 'undefined' &&
      typeof navigator.locks?.request === 'function'
      ? navigator.locks
      : undefined;
  } catch {
    return undefined;
  }
}
function unavailable() {
  return new Error('resource-cleanup-coordination-unavailable');
}
function anotherWindow() {
  return new Error('resource-cleanup-another-window');
}

async function acquireShared(page: PageProtection) {
  let release!: () => void,
    grant!: () => void,
    rejectGrant!: (error: unknown) => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const granted = new Promise<void>((resolve, reject) => {
    grant = resolve;
    rejectGrant = reject;
  });
  const done = page.manager.request<void>(
    page.name,
    { mode: 'shared' },
    (lock) => {
      if (!lock || lock.mode !== 'shared' || lock.name !== page.name)
        throw unavailable();
      grant();
      return hold;
    },
  );
  const shared = { release, done };
  page.shared = shared;
  void done.catch((error) => {
    page.reliable = false;
    if (page.shared === shared) page.shared = undefined;
    rejectGrant(error);
  });
  await granted;
}
async function ensureShared(page: PageProtection, restoring = false) {
  if (!restoring && page.paused) await page.paused;
  if (page.releasing) await page.releasing;
  if (!page.reliable || !page.holders) return;
  if (page.acquiring) {
    await page.acquiring;
    return;
  }
  if (page.shared) return;
  if (!page.acquiring) {
    const acquiring = acquireShared(page).catch(() => {
      page.reliable = false;
    });
    page.acquiring = acquiring;
    void acquiring.finally(() => {
      if (page.acquiring === acquiring) page.acquiring = undefined;
    });
  }
  await page.acquiring;
}
function releasePage(databaseName: string, page: PageProtection) {
  page.holders--;
  if (page.holders) return;
  const shared = page.shared;
  page.shared = undefined;
  if (shared) {
    shared.release();
    const releasing = shared.done.then(
      () => {},
      () => {},
    );
    page.releasing = releasing;
    void releasing.then(() => {
      if (page.releasing === releasing) page.releasing = undefined;
      if (!page.holders && !page.paused && pages.get(databaseName) === page)
        pages.delete(databaseName);
    });
  } else if (!page.paused && pages.get(databaseName) === page)
    pages.delete(databaseName);
}

// One lifecycle shared lock covers every ReaderStorage instance in this page.
// Unsupported/rejected lock APIs never prevent ordinary library reads/writes.
export async function protectResourceCleanupPage(
  databaseName: string,
): Promise<() => void> {
  const manager = lockManager();
  if (!manager) return () => {};
  let page = pages.get(databaseName);
  if (!page) {
    page = {
      name: 'malo-library-resource-lifecycle:' + databaseName,
      manager,
      holders: 0,
      reliable: true,
    };
    pages.set(databaseName, page);
  }
  page.holders++;
  await ensureShared(page);
  let released = false;
  const protectedPage = page;
  return () => {
    if (!released) {
      released = true;
      releasePage(databaseName, protectedPage);
    }
  };
}

export async function withResourceCleanupCoordination<T>(
  databaseName: string,
  work: () => Promise<T>,
): Promise<T> {
  const page = pages.get(databaseName),
    manager = lockManager();
  if (page?.paused) throw anotherWindow();
  if (
    !page ||
    !page.reliable ||
    !page.holders ||
    !manager ||
    page.manager !== manager ||
    !page.shared
  )
    throw unavailable();
  let workFailure: unknown;
  try {
    // Elect one upgrader while all pages still hold their shared protection.
    // Without this gate, two simultaneous cleanups could both drop shared
    // locks and one could delete resources owned by the other's undo state.
    return await manager.request(
      page.name + ':cleanup',
      { mode: 'exclusive', ifAvailable: true },
      async (coordinator) => {
        if (!coordinator) throw anotherWindow();
        if (
          coordinator.mode !== 'exclusive' ||
          coordinator.name !== page.name + ':cleanup'
        )
          throw unavailable();
        if (page.paused) throw anotherWindow();
        let resume!: () => void;
        page.paused = new Promise<void>((resolve) => {
          resume = resolve;
        });
        try {
          await page.acquiring;
          const shared = page.shared;
          if (!shared || !page.reliable || !page.holders) throw unavailable();
          page.shared = undefined;
          shared.release();
          await shared.done;
          return await manager.request(
            page.name,
            { mode: 'exclusive', ifAvailable: true },
            async (lock) => {
              if (!lock) throw anotherWindow();
              if (lock.mode !== 'exclusive' || lock.name !== page.name)
                throw unavailable();
              try {
                return await work();
              } catch (error) {
                workFailure = error;
                throw error;
              }
            },
          );
        } finally {
          // The election lock stays held until own-page shared protection is
          // restored. New same-page loads wait on paused rather than deadlock.
          await ensureShared(page, true);
          page.paused = undefined;
          resume();
          if (!page.holders && pages.get(databaseName) === page)
            pages.delete(databaseName);
        }
      },
    );
  } catch (error) {
    if (
      error === workFailure ||
      (error instanceof Error &&
        [
          'resource-cleanup-another-window',
          'resource-cleanup-coordination-unavailable',
        ].includes(error.message))
    )
      throw error;
    throw unavailable();
  }
}
