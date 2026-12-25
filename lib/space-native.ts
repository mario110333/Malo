import {
  NativeFileError,
  requestNativeFile,
  type FileBridge,
} from './native-files';

export type SpaceFile = {
  path: string;
  content?: string;
  version?: string;
  fragment?: string;
  error?: string;
};

// Absolute paths here are already decoded by the index. Relative hrefs are
// still Markdown URLs. Keep the two forms separate, including literal # and %.
function requestLink(path: string) {
  if (!/^[a-z]:[\\/]/i.test(path)) return path;
  return (
    path.slice(0, 3) +
    path.slice(3).split(/[\\/]/).map(encodeURIComponent).join('/')
  );
}

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
}

export async function readSpaceLinks(
  bridge: FileBridge,
  entryPath: string,
  sourcePath: string,
  hrefs: readonly string[],
  signal?: AbortSignal,
): Promise<SpaceFile[]> {
  checkSignal(signal);
  const files: SpaceFile[] = [];
  for (let offset = 0; offset < hrefs.length;) {
    checkSignal(signal);
    const links = hrefs.slice(offset, offset + 16).map(requestLink);
    try {
      const batch = await requestNativeFile(
        bridge,
        {
          operation: 'space-read',
          path: entryPath,
          sourcePath,
          links,
          background: true,
        },
        signal,
      );
      checkSignal(signal);
      if (batch.files.length !== links.length)
        throw new NativeFileError('invalid-result');
      // The host limits aggregate bytes as well as the number of files. A
      // partial batch always advances and the next request starts at its tail.
      const rest = batch.files.findIndex(
        (item) => item.error === 'batch-limit',
      );
      if (rest === 0) throw new NativeFileError('invalid-result');
      const n = rest < 0 ? links.length : rest;
      files.push(...batch.files.slice(0, n));
      offset += n;
    } catch (error) {
      if (
        signal?.aborted ||
        (error instanceof NativeFileError && error.code === 'cancelled')
      ) {
        throw new DOMException('Cancelled', 'AbortError');
      }
      throw error;
    }
  }
  return files;
}

export async function chooseSpaceRoot(
  bridge: FileBridge,
  entryPath: string,
): Promise<string | null> {
  const result = await requestNativeFile(bridge, {
    operation: 'space-folder',
    path: entryPath,
  });
  return result.root;
}

export async function listSpaceRoots(
  bridge: FileBridge,
  entryPath: string,
  signal: AbortSignal,
  spaceCursor?: string,
) {
  checkSignal(signal);
  const scope = await requestNativeFile(
    bridge,
    { operation: 'space-list', path: entryPath, background: true, spaceCursor },
    signal,
  );
  checkSignal(signal);
  return scope;
}

export const SPACE_FILES = 32768;
type Listing = Awaited<ReturnType<typeof listSpaceRoots>>;

/** One native cursor, tied to the issuing entry and its current folder grants.
 * Counts on each page are cumulative. Never merge different grants or accept
 * a replayed page as the end of a listing. */
export async function finishSpaceListing(
  first: Listing,
  bridge: FileBridge,
  entry: string,
  signal: AbortSignal,
) {
  const paths = first.paths.slice();
  const seen = new Set<string>();
  let length = paths.reduce((sum, path) => sum + path.length, 0);
  let page = first;
  while (page.next) {
    const cursor = page.next;
    if (seen.has(cursor) || seen.size >= 512)
      throw new NativeFileError('invalid-result');
    seen.add(cursor);
    page = await listSpaceRoots(bridge, entry, signal, cursor);
    length += page.paths.reduce((sum, path) => sum + path.length, 0);
    if (
      page.roots.length !== first.roots.length ||
      page.roots.some((root, i) => root !== first.roots[i]) ||
      paths.length + page.paths.length > SPACE_FILES ||
      length > 4 * 1024 * 1024
    )
      throw new NativeFileError('invalid-result');
    paths.push(...page.paths);
  }
  return { ...page, paths: paths.sort() };
}

export async function clearSpaceRoots(bridge: FileBridge, entryPath: string) {
  await requestNativeFile(bridge, {
    operation: 'space-clear',
    path: entryPath,
  });
}
