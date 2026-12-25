import type { ReaderDocument } from './documents';
import { readOnlyDocumentSource } from './document-association';
import type { FileBridge } from './native-files';
import {
  finishSpaceListing,
  listSpaceRoots,
  readSpaceLinks,
  SPACE_FILES,
  type SpaceFile,
} from './space-native';
import { resolveSpaceLink, spaceKey, spaceName } from './space-path';
import type {
  OutlineInput,
  OutlineResult,
  SpaceAnchor,
  SpaceOutline,
  SpacePhrase,
  SpaceRef,
} from './space-outline';
import { unpackOutlines, type OutlineMessage } from './space-outline-packet';

export { resolveSpaceLink, spaceError, spaceKey } from './space-path';
export { SPACE_FILES } from './space-native';
export type { SpaceRef, SpaceAnchor } from './space-outline';

type Meta = {
  path: string;
  title: string;
  summary: string;
  error?: string;
  draft?: boolean;
  version?: string;
};
export type SpaceRead = Meta &
  SpaceAnchor & { source: string; fragment?: string; quote?: string; verifiedPassage?: string };
export type SpaceNode = Meta & { id: string; depth: number; pending?: boolean };
export type SpaceEdge = {
  source: string;
  target: string;
  count: number;
  refs: SpaceRef[];
};
export type SpaceGraph = {
  root: string;
  nodes: SpaceNode[];
  edges: SpaceEdge[];
  done: boolean;
  limited: boolean;
  processed: number;
  maxFiles: number;
  resumed: number;
  roots: string[];
  skipped: number;
  inaccessible: number;
  discovered: number;
  read: number;
  denied: number;
  failed: number;
  references: number;
  phrasesLimited: boolean;
  limits: string[];
  phrases: Map<string, SpacePhrase[]>;
};
export type SpaceScan = {
  signal?: AbortSignal;
  /** Continue the same discovery snapshot, never used for refresh or preview. */
  resume?: boolean;
  maxFiles?: number;
  maxDepth?: number;
  onProgress?: (snapshot: SpaceGraph) => void;
};
export type SpaceOptions = {
  entryPath: string;
  /** Earlier document from the same reading trail. Native scope still applies. */
  authorityPath?: string;
  source: string;
  /** Refresh the entrance through the same scoped bridge unless reading a draft. */
  refreshEntry?: boolean;
  bridge?: FileBridge | null;
  documents?: readonly ReaderDocument[];
};

const FILE_BATCH = 32;
const DEFAULT_FILES = 1200;
// Bound pairs, occurrences and text separately. Leave room for additional
// citations on existing pairs when the pair budget is exhausted.
const MAX_EDGES = 393216;
const MAX_REFS = 458752;
const MAX_PHRASES = 60000;
const MAX_CHARS = 64 * 1024 * 1024;
const MAX_REF_CHARS = 64 * 1024 * 1024;
const deniedErrors = new Set([
  'outside-scope',
  'access-denied',
  'link-network-unavailable',
  'link-reparse-unavailable',
  'link-cloud-unavailable',
  'not-opened',
]);

function check(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
}

// One lazy worker handles both hover and discovery. Discovery submits short batches so a preview never waits for a complete crawl. Release on inactivity.
function parserClient() {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let chain = Promise.resolve();
  const release = () => {
    clearTimeout(idle);
    worker?.terminate();
    worker = undefined;
  };
  const send = async (
    inputs: OutlineInput[],
    signal: AbortSignal,
  ): Promise<OutlineResult[]> => {
    check(signal);
    clearTimeout(idle);
    // Pure Node harnesses and older preview hosts can still inspect small samples.
    if (typeof Worker === 'undefined') {
      const { parseOutline } = await import('./space-outline');
      check(signal);
      return inputs.map((input) => {
        if (input.source.length > 256 * 1024) return { error: 'too-large' };
        try {
          return { outline: parseOutline(input) };
        } catch {
          return { error: 'parse' };
        }
      });
    }
    try {
      worker ??= new Worker(
        new URL('./space-index.worker.ts', import.meta.url),
        { type: 'module' },
      );
    } catch {
      return inputs.map(() => ({ error: 'parse' }));
    }
    const active = worker;
    return new Promise<OutlineResult[]>((resolve, reject) => {
      const cancel = () => finish({ error: 'cancelled' });
      const timer = setTimeout(() => finish({ error: 'parse-timeout' }), 6000);
      function finish(result: OutlineResult[] | { error: string }) {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        active.onmessage = active.onerror = active.onmessageerror = null;
        if (!Array.isArray(result) || signal.aborted) release();
        else idle = setTimeout(release, 8000);
        if (signal.aborted) reject(new DOMException('Cancelled', 'AbortError'));
        else resolve(Array.isArray(result) ? result : inputs.map(() => result));
      }
      signal.addEventListener('abort', cancel, { once: true });
      active.onmessage = (event: MessageEvent<OutlineMessage>) => {
        try {
          finish(unpackOutlines(event.data, inputs.length));
        } catch {
          finish({ error: 'parse' });
        }
      };
      active.onerror = active.onmessageerror = () => finish({ error: 'parse' });
      try {
        active.postMessage(inputs);
      } catch {
        finish({ error: 'parse' });
      }
    });
  };
  return {
    parse(inputs: OutlineInput[], signal: AbortSignal) {
      const job = chain.then(() => send(inputs, signal));
      chain = job.then(
        () => undefined,
        () => undefined,
      );
      return job;
    },
    release,
  };
}

type File = SpaceFile & { draft?: boolean };
type CachedRead = { source: string; fragment: string; outline: SpaceOutline; verifyPhrase?: SpacePhrase };

function limit(
  n: number | undefined,
  fallback: number,
  min: number,
  max: number,
) {
  return Number.isFinite(n)
    ? Math.max(min, Math.min(max, Math.floor(n!)))
    : fallback;
}

/** One-based raw line, with no newline conversion in the retained source. */
export function originalLine(text: string, line: number) {
  if (!Number.isInteger(line) || line < 1) return;
  const breaks = /\r\n?|\n/g;
  let start = 0;
  for (let i = 1; i < line; i++) {
    if (!breaks.exec(text)) return;
    start = breaks.lastIndex;
  }
  const end = breaks.exec(text)?.index ?? text.length;
  return text.slice(start, end);
}

export function createSpaceIndex(options: SpaceOptions) {
  const { bridge, source } = options;
  const root = options.entryPath.replace(/\//g, '\\');
  const authority = options.authorityPath?.replace(/\//g, '\\') || root;
  const rootKey = spaceKey(root);
  let life = new AbortController();
  const parser = parserClient();
  const memory = new Map<string, File>();
  // Continuing an existing map can replay its bounded discovery data. Any
  // request for actual text still goes through files() and checks its version.
  const outlines = new Map<
    string,
    { version?: string; draft?: boolean; size: number; outline: SpaceOutline }
  >();
  let previous:
    | { maxFiles: number; maxDepth: number; roots: string[]; paths: string[] }
    | undefined;
  const cached = new Map<string, CachedRead>();
  let known = new Set<string>([root]);
  const sessionSignal = (signal?: AbortSignal) => {
    // A StrictMode re-attachment may reuse the same context after cleanup.
    // Previous promises still hold the aborted signal, never this new one.
    if (life.signal.aborted) life = new AbortController();
    return signal ? AbortSignal.any([life.signal, signal]) : life.signal;
  };

  for (const doc of options.documents ?? []) {
    if (doc.structured || doc.unloaded || doc.fileKind === 'text') continue;
    const path = readOnlyDocumentSource(doc).filePath;
    if (!path) continue;
    const key = spaceKey(path);
    const draft = doc.draft !== undefined;
    if (draft || (!bridge && !memory.has(key))) {
      memory.set(key, { path, content: doc.draft ?? doc.content, draft });
    }
  }
  if (!bridge || !options.refreshEntry || memory.has(rootKey)) {
    memory.set(rootKey, {
      path: root,
      content: source,
      draft: !!memory.get(rootKey)?.draft,
    });
  }

  async function files(paths: string[], signal: AbortSignal): Promise<File[]> {
    check(signal);
    const unloaded: string[] = [];
    const out: File[] = paths.map((path) => {
      const key = spaceKey(path);
      const opened = memory.get(key);
      if (opened && (!bridge || key === rootKey)) return opened;
      unloaded.push(path);
      return { path, error: 'not-found' };
    });
    if (bridge && unloaded.length) {
      let response: SpaceFile[];
      try {
        response = await readSpaceLinks(
          bridge,
          authority,
          root,
          unloaded,
          signal,
        );
      } catch (error) {
        check(signal);
        const code = (error as { code?: string })?.code ?? 'not-opened';
        response = unloaded.map((path) => ({ path, error: code }));
      }
      check(signal);
      let i = 0;
      for (const [n, file] of out.entries()) {
        if (file.error !== 'not-found') continue;
        const result = response[i++];
        const key = spaceKey(file.path);
        // Never disclose out-of-scope drafts through a link in an unrelated file.
        // A missing on-disk file may still have an explicitly opened local draft.
        const opened = memory.get(key);
        if (
          result &&
          (!result.error || result.error === 'not-found') &&
          spaceKey(result.path) === key
        ) {
          out[n] = opened ?? result;
        } else
          out[n] = { path: file.path, error: result?.error ?? 'link-invalid' };
      }
    }
    return out;
  }

  /** Reread disk on each request. Only reuse token results against equal text,
   * and never keep library snapshots as a fallback for missing local files. */
  async function read(
    from: string,
    href: string,
    signal?: AbortSignal,
    at?: string,
    verifyPhrase?: SpacePhrase,
  ): Promise<SpaceRead> {
    const request = sessionSignal(signal);
    check(request);
    const target =
      known.has(href) || (from === href && /^[a-z]:[\\/]/i.test(from))
        ? { path: href, fragment: at ?? '' }
        : resolveSpaceLink(from, href);
    const path = target?.path ?? '';
    const fragment = target?.fragment ?? '';
    const fallback = {
      path,
      fragment,
      title: spaceName(path),
      summary: '',
      source: '',
    };
    if (!target) return { ...fallback, error: 'link-invalid' };
    const [file] = await files([path], request);
    check(request);
    const key = spaceKey(path);
    if (file.error || file.version !== outlines.get(key)?.version) {
      outlines.delete(key);
      cached.delete(key);
    }
    if (file.error || file.content === undefined)
      return { ...fallback, error: file.error ?? 'not-opened' };
    const hit = cached.get(key);
    let outline: SpaceOutline;
    if (hit?.source === file.content && hit.fragment === fragment &&
        hit.verifyPhrase?.key === verifyPhrase?.key && hit.verifyPhrase?.line === verifyPhrase?.line) {
      outline = hit.outline;
    } else {
      const [result] = await parser.parse(
        [{ path, source: file.content, fragment, links: false, verifyPhrase }],
        request,
      );
      check(request);
      if (!result.outline)
        return { ...fallback, error: result.error ?? 'parse' };
      outline = result.outline;
      if (file.content.length <= 512 * 1024) {
        cached.delete(key);
        if (cached.size >= 6) cached.delete(cached.keys().next().value!);
        cached.set(key, { source: file.content, fragment, outline, verifyPhrase });
      }
    }
    return {
      path,
      fragment,
      title: outline.title || fallback.title,
      summary: outline.summary,
      source: file.content,
      verifiedPassage: outline.verifiedPassage,
      draft: file.draft,
      version: file.version,
      quote: outline.anchorLine
        ? originalLine(file.content, outline.anchorLine)
        : undefined,
      anchorId: outline.anchorId,
      anchorHeading: outline.anchorHeading,
      anchorLine: outline.anchorLine,
      anchorState: outline.anchorState,
    };
  }

  /** Breadth-first traversal. All targets one hop closer have already been
   * discovered when a file is parsed. Only requested local links enter the queue. */
  async function scan(settings: SpaceScan = {}): Promise<SpaceGraph> {
    const signal = sessionSignal(settings.signal);
    check(signal);
    const maxDepth = limit(settings.maxDepth, Infinity, 0, SPACE_FILES);
    let scope: Awaited<ReturnType<typeof listSpaceRoots>> = bridge
      ? await listSpaceRoots(bridge, authority, signal)
      : { roots: [], paths: [], limited: false, skipped: 0 };
    check(signal);
    const maxFiles = limit(
      settings.maxFiles,
      scope.roots.length ? SPACE_FILES : DEFAULT_FILES,
      1,
      SPACE_FILES,
    );
    // Let the first outbound links appear while the host is still traversing
    // directories. A failed continuation never becomes a complete listing.
    let listed = false;
    const pages =
      bridge && scope.next
        ? finishSpaceListing(scope, bridge, authority, signal)
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            )
            .finally(() => {
              listed = true;
            })
        : undefined;
    async function finishListing() {
      if (!pages || !scope.next) return;
      const result = await pages;
      check(signal);
      if ('error' in result) throw result.error;
      scope = result.value;
    }
    if (settings.resume && previous) await finishListing();
    const equal = (a: string[], b: string[]) =>
      a.length === b.length && a.every((value, i) => value === b[i]);
    const sameScope =
      previous &&
      !scope.next &&
      equal(scope.roots, previous.roots) &&
      equal(scope.paths, previous.paths);
    const resume =
      settings.resume &&
      sameScope &&
      previous &&
      previous.maxDepth === maxDepth &&
      maxFiles > previous.maxFiles;
    if (!sameScope) {
      outlines.clear();
      cached.clear();
    }
    const nodes = new Map<string, SpaceNode>();
    const edges: SpaceEdge[] = [];
    const firstEdge = new Map<string, number>();
    const queue: string[] = [];
    const phrases = new Map<string, SpacePhrase[]>();
    const limits = new Set<string>();
    let phraseCount = 0,
      phrasesLimited = false;
    let processed = 0,
      resumed = 0,
      characters = 0,
      refCount = 0,
      last = 0;
    let refCharacters = 0;
    const seen = new Set<string>();
    const found = new Set<string>();
    function countListing() {
      if (scope.limited) limits.add('listing');
      for (const path of scope.paths) found.add(spaceKey(path));
    }
    countListing();
    known = seen;
    function discover(path: string, depth: number, label = '') {
      const key = spaceKey(path);
      if (nodes.has(key)) return nodes.get(key);
      found.add(key);
      if (
        depth > maxDepth ||
        nodes.size >= maxFiles + Math.min(800, maxFiles)
      ) {
        limits.add(depth > maxDepth ? 'depth' : 'files');
        return;
      }
      const node: SpaceNode = {
        path,
        id: path,
        depth,
        title: label || spaceName(path),
        summary: '',
        pending: true,
      };
      if (queue.length < maxFiles) queue.push(key);
      else {
        limits.add('files');
        node.pending = false;
        node.error = 'limit';
      }
      nodes.set(key, node);
      seen.add(path);
      return node;
    }
    function snapshot(done: boolean): SpaceGraph {
      const files = Array.from(nodes.values());
      // The entry controls discovery only. Once both directions are known,
      // the same occurrence number must mean the same quotation. Visit files
      // in a fixed directory order and preserve the order within each source.
      const ordered = edges.slice();
      const available = new Map<string, SpacePhrase[]>();
      if (done) {
        // Each source is committed exactly once and its edges form one run.
        // Sort files, not every citation. Reuse the same order for quotations.
        const paths = Array.from(nodes, ([key, file]) => ({
          key,
          file,
          directory: key.slice(0, key.lastIndexOf('\\')),
        }));
        paths.sort((a, b) => {
          if (a.directory === b.directory)
            return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
          return a.directory < b.directory ? -1 : 1;
        });
        let cursor = 0;
        for (const { file } of paths) {
          const lines = phrases.get(file.id);
          if (lines) available.set(file.id, lines);
          let i = firstEdge.get(file.id);
          if (i === undefined) continue;
          while (i < edges.length && edges[i].source === file.id)
            ordered[cursor++] = edges[i++];
        }
      }
      let read = 0,
        denied = 0,
        failed = 0;
      for (const node of files) {
        if (node.pending || node.error === 'limit') continue;
        if (!node.error) read++;
        else if (deniedErrors.has(node.error)) denied++;
        else failed++;
      }
      return {
        root,
        nodes: files,
        roots: scope.roots,
        skipped: scope.skipped,
        inaccessible: scope.inaccessible ?? 0,
        discovered: found.size,
        read,
        denied,
        failed,
        references: refCount,
        phrasesLimited,
        limits: [...limits],
        phrases: available,
        edges: ordered,
        done,
        limited: limits.size > 0,
        processed,
        resumed,
        maxFiles,
      };
    }
    function link(node: SpaceNode, outline: SpaceOutline) {
      if (outline.truncated) limits.add('file-links');
      if (
        outline.phrasesLimited ||
        phraseCount + (outline.phrases?.length ?? 0) > MAX_PHRASES
      )
        phrasesLimited = true;
      if (outline.phrases?.length && phraseCount < MAX_PHRASES) {
        const items = outline.phrases.slice(0, MAX_PHRASES - phraseCount);
        phraseCount += items.length;
        phrases.set(node.id, items);
      }
      const grouped = new Map<string, SpaceEdge>();
      for (const { path, ref } of outline.links) {
        // A second occurrence spends no new pair. Even at the pair limit,
        // keep looking past new targets for more evidence on existing ones.
        const key = spaceKey(path);
        let edge = grouped.get(key);
        if (!edge && edges.length >= MAX_EDGES) {
          limits.add('pairs');
          continue;
        }
        const cost =
          path.length +
          ref.heading.length +
          ref.label.length +
          ref.href.length +
          ref.fragment.length;
        if (refCount >= MAX_REFS || refCharacters + cost > MAX_REF_CHARS) {
          limits.add(refCount >= MAX_REFS ? 'occurrences' : 'fields');
          break;
        }
        if (!edge) {
          const dest = discover(path, node.depth + 1, ref.label);
          if (!dest) continue;
          edge = { source: node.id, target: dest.id, count: 0, refs: [] };
          if (!grouped.size) firstEdge.set(node.id, edges.length);
          grouped.set(key, edge);
          edges.push(edge);
        }
        refCharacters += cost;
        edge.count++;
        edge.refs.push(ref);
        refCount++;
      }
    }
    discover(root, 0);
    let remainingPaths = 0;
    // Resolve real outbound links before supplementing with incoming and isolated files.
    while (true) {
      // An entire batch of explicit links uses the same scoped native
      // checks whether or not the directory walk has finished. Wait for
      // its exact, sorted result before supplementing from the directory.
      if (
        scope.next &&
        (listed ||
          processed === queue.length ||
          (processed > 1 && queue.length - processed < FILE_BATCH))
      ) {
        await finishListing();
        countListing();
      }
      while (
        (processed === queue.length ||
          (processed > 1 &&
            scope.roots.length &&
            !Number.isFinite(maxDepth) &&
            queue.length - processed < FILE_BATCH &&
            queue.length < maxFiles)) &&
        remainingPaths < scope.paths.length
      ) {
        const n = Math.min(scope.paths.length, remainingPaths + FILE_BATCH);
        for (; remainingPaths < n; remainingPaths++)
          discover(scope.paths[remainingPaths], 0);
      }
      if (processed === queue.length) break;
      check(signal);
      const pending = queue
        .slice(processed, processed + FILE_BATCH)
        .map((key) => nodes.get(key)!);
      const held = pending.map((n) =>
        resume ? outlines.get(spaceKey(n.path)) : undefined,
      );
      const needed = pending.filter((_, i) => !held[i]).map((n) => n.path);
      const records =
        needed.length > 16
          ? (
              await Promise.all([
                files(needed.slice(0, 16), signal),
                files(needed.slice(16), signal),
              ])
            ).flat()
          : needed.length
            ? await files(needed, signal)
            : [];
      let record = 0;
      const jobs: {
        node: SpaceNode;
        key: string;
        size: number;
        input: OutlineInput;
        prior?: SpaceOutline;
      }[] = [];
      for (const [i, node] of pending.entries()) {
        check(signal);
        const saved = held[i];
        const file = saved ? undefined : records[record++];
        const key = queue[processed++];
        const updated = {
          ...node,
          pending: false,
          draft: saved?.draft ?? file?.draft,
          version: saved?.version ?? file?.version,
        };
        nodes.set(key, updated);
        if (!saved && (file?.error || file?.content === undefined)) {
          updated.error = file?.error ?? 'not-opened';
          outlines.delete(key);
          continue;
        }
        if (saved) resumed++;
        const size = saved?.size ?? file?.content?.length ?? 0;
        characters += size;
        if (characters > MAX_CHARS) {
          limits.add('text');
          updated.error = 'limit';
          break;
        }
        const hit = outlines.get(key);
        const reusable =
          hit &&
          (memory.has(key) || (file?.version && file.version === hit.version));
        jobs.push({
          node: updated,
          key,
          size,
          input: { path: node.path, source: file?.content ?? '', links: true },
          prior: saved?.outline ?? (reusable ? hit.outline : undefined),
        });
      }
      // Bound worker traffic for small files while allowing previews between
      // large ones. Always commit in discovery order, including cache hits.
      for (let cursor = 0; cursor < jobs.length;) {
        const queueStart = cursor;
        const batch: OutlineInput[] = [];
        let size = 0;
        while (cursor < jobs.length && size < 128 * 1024) {
          const job = jobs[cursor++];
          if (!job.prior) {
            size += job.input.source.length;
            batch.push(job.input);
          }
        }
        const results = batch.length ? await parser.parse(batch, signal) : [];
        check(signal);
        let next = 0;
        for (let j = queueStart; j < cursor; j++) {
          const { key, node, prior, size } = jobs[j];
          const result = prior ? { outline: prior } : results[next++];
          if (result.outline) {
            const outline = result.outline;
            node.title = outline.title || node.title;
            node.summary = outline.summary;
            link(node, outline);
            if (
              maxFiles < SPACE_FILES &&
              refCharacters <= MAX_REF_CHARS &&
              refCount < MAX_REFS &&
              edges.length < MAX_EDGES &&
              (node.version || memory.has(key)) &&
              phraseCount < MAX_PHRASES
            )
              outlines.set(key, {
                version: node.version,
                draft: node.draft,
                size,
                outline,
              });
          } else node.error = result.error ?? 'parse';
        }
      }
      if (characters > MAX_CHARS) break;
      if (
        settings.onProgress &&
        (processed < queue.length ||
          remainingPaths < scope.paths.length ||
          scope.next) &&
        (processed === 1 ||
          processed <= FILE_BATCH + 1 ||
          performance.now() - last > 200)
      ) {
        settings.onProgress(snapshot(false));
        last = performance.now();
      }
    }
    if (scope.next) {
      await finishListing();
      countListing();
    }
    check(signal);
    for (let i = processed; i < queue.length; i++) {
      const key = queue[i];
      nodes.set(key, { ...nodes.get(key)!, pending: false, error: 'limit' });
    }
    const result = snapshot(true);
    previous = { maxFiles, maxDepth, roots: scope.roots, paths: scope.paths };
    settings.onProgress?.(result);
    return result;
  }

  return {
    root,
    authority,
    read,
    scan,
    dispose() {
      life.abort();
      parser.release();
      cached.clear();
      outlines.clear();
      previous = undefined;
      known.clear();
      // memory contains only the supplied source and references to existing drafts.
      // Keep them usable on React's development-only effect re-attachment.
    },
  };
}
export type SpaceIndex = ReturnType<typeof createSpaceIndex>;

/** Resolve duplicate titles a path component at a time. Paths with different
 * suffixes cannot collide later. Stop as soon as a label is unique and
 * does not shadow an existing title, instead of indexing every ancestor. */
export function spaceLabels(
  nodes: readonly Pick<SpaceNode, 'id' | 'path' | 'title'>[],
) {
  const labels = new Map<string, string>();
  const names = new Map<string, number>();
  for (const node of nodes) {
    const title = node.title || spaceName(node.path);
    const key = title.toLowerCase();
    names.set(key, (names.get(key) ?? 0) + 1);
    labels.set(node.id, title);
  }
  type Item = { id: string; parts: string[] };
  const duplicates: Item[] = [];
  for (const n of nodes)
    if (names.get(labels.get(n.id)!.toLowerCase())! > 1)
      duplicates.push({ id: n.id, parts: n.path.split(/[\\/]/) });
  let buckets = [duplicates];
  for (let depth = 1; buckets.length; depth++) {
    const next: Item[][] = [];
    for (const bucket of buckets) {
      const groups = new Map<string, Item[]>();
      for (const item of bucket) {
        const part = item.parts[item.parts.length - depth].toLowerCase();
        const group = groups.get(part);
        if (group) group.push(item);
        else groups.set(part, [item]);
      }
      for (const group of groups.values()) {
        const deeper: Item[] = [];
        for (const item of group) {
          const i = item.parts.length - depth;
          if (!i || group.length === 1) {
            const label = item.parts.slice(i).join(' / ');
            if (!i || !names.has(label.toLowerCase())) {
              labels.set(item.id, label);
              continue;
            }
          }
          deeper.push(item);
        }
        if (deeper.length) next.push(deeper);
      }
    }
    buckets = next;
  }
  return labels;
}
