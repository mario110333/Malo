import { phraseText } from './space-phrases';
import {
  originalLine,
  spaceError,
  type SpaceEdge,
  type SpaceGraph,
  type SpaceIndex,
  type SpaceNode,
  type SpaceRead,
  type SpaceRef,
} from './space-index';

type SpaceMatch = {
  from: string;
  to: string;
} & (
  | { kind: 'link'; ref: SpaceRef }
  | { kind: 'common'; left: number; right: number; key: string }
);
export type SpaceExcerpt = {
  id: string;
  ref?: SpaceRef;
  text: string;
  detail: string;
  error?: string;
  draft?: boolean;
};
export type SpacePreview = {
  kind: SpaceMatch['kind'] | 'file' | 'compare';
  first: SpaceExcerpt;
  second?: SpaceExcerpt;
  total: number;
};
type Posting = { id: string; lines: number[] };

type Neighborhood = Map<string, SpaceMatch[]>;
type Endpoint = { links: SpaceEdge[]; common?: Neighborhood };

// Store references to existing edges at their endpoints. Materialize the
// occurrence list only for the few documents the reader is inspecting.
function neighborhoods(endpoints: Map<string, Endpoint>) {
  const recent = new Map<string, Neighborhood>();
  function lookup(id: string) {
    const endpoint = endpoints.get(id);
    if (!endpoint) return;
    const cached = recent.get(id);
    if (cached) return cached;
    const result: Neighborhood = new Map();
    for (const edge of endpoint.links) {
      const other = edge.source === id ? edge.target : edge.source;
      // Both endpoints encounter the same directed edges in scan order.
      const shared = recent.get(other)?.get(id);
      if (shared) {
        result.set(other, shared);
        continue;
      }
      let hits = result.get(other);
      if (!hits) result.set(other, (hits = []));
      for (const ref of edge.refs)
        hits.push({ kind: 'link', from: edge.source, to: edge.target, ref });
    }
    if (endpoint.common)
      for (const [other, hits] of endpoint.common) result.set(other, hits);
    if (recent.size >= 8) recent.delete(recent.keys().next().value!);
    recent.set(id, result);
    return result;
  }
  return {
    size: endpoints.size,
    get: lookup,
    *[Symbol.iterator]() {
      for (const id of endpoints.keys()) yield [id, lookup(id)!] as const;
    },
  };
}

function linked(endpoints: Map<string, Endpoint>, a: string, b: string) {
  const left = endpoints.get(a)?.links,
    right = endpoints.get(b)?.links;
  if (!left?.length || !right?.length) return false;
  const links = left.length < right.length ? left : right;
  const other = links === left ? b : a;
  return links.some((e) => e.source === other || e.target === other);
}

export function indexRelations(graph: SpaceGraph) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const endpoints = new Map<string, Endpoint>();
  function ensure(id: string) {
    let row = endpoints.get(id);
    if (!row) endpoints.set(id, (row = { links: [] }));
    return row;
  }
  for (const edge of graph.edges) {
    const { source, target } = edge;
    if (
      !edge.refs.length ||
      source === target ||
      !nodes.has(source) ||
      !nodes.has(target)
    )
      continue;
    ensure(source).links.push(edge);
    ensure(target).links.push(edge);
  }
  // Count distinct files for boilerplate detection and keep each source line
  // for navigation. Never turn a hint into a graph edge.
  const maxFrequency = Math.max(
    2,
    Math.min(4, Math.floor(graph.nodes.length / 10)),
  );
  const postings = new Map<string, Posting[] | null>();
  for (const [id, lines] of graph.phrases) {
    for (const { key, line } of lines) {
      const bucket = postings.get(key);
      if (!bucket) {
        if (bucket !== null) postings.set(key, [{ id, lines: [line] }]);
      } else if (bucket[bucket.length - 1].id !== id) {
        if (bucket.length === maxFrequency) postings.set(key, null);
        else bucket.push({ id, lines: [line] });
      } else {
        const lines = bucket[bucket.length - 1].lines;
        if (lines[lines.length - 1] !== line) lines.push(line);
      }
    }
  }
  let commonCount = 0;
  for (const [key, bucket] of postings) {
    if (!bucket || bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i++) {
      const a = bucket[i];
      for (let j = i + 1; j < bucket.length; j++) {
        if (commonCount >= 20000) break;
        const b = bucket[j];
        let pair = endpoints.get(a.id)?.common?.get(b.id);
        if (!pair) {
          if (
            !nodes.has(a.id) ||
            !nodes.has(b.id) ||
            a.id === b.id ||
            linked(endpoints, a.id, b.id)
          )
            continue;
          pair = [];
          (ensure(a.id).common ??= new Map()).set(b.id, pair);
          (ensure(b.id).common ??= new Map()).set(a.id, pair);
        }
        // Pair by occurrence. A sentence repeated on one side should remain
        // reachable without producing a Cartesian product of identical hits.
        for (let k = 0; k < Math.max(a.lines.length,b.lines.length) && commonCount < 20000; k++) {
          pair.push({
            kind: 'common',
            from: a.id,
            to: b.id,
            key,
            left: a.lines[Math.min(k,a.lines.length-1)],
            right: b.lines[Math.min(k,b.lines.length-1)],
          });
          commonCount++;
        }
      }
    }
    if (commonCount >= 20000) break;
  }
  return { nodes, neighbors: neighborhoods(endpoints) };
}
export type Relations = ReturnType<typeof indexRelations>;

function snippet(value: string, near = '') {
  const compact = value.trim();
  const length = Math.max(200, Math.min(240, near.length));
  if (compact.length <= length) return compact;
  const center = near ? compact.indexOf(near) : -1;
  const before = Math.min(60, Math.max(0, length - near.length));
  const start = Math.max(0, Math.min(compact.length - length, center - before));
  return (
    (start ? '…' : '') +
    compact.slice(start, start + length) +
    (start + length < compact.length ? '…' : '')
  );
}
function fileExcerpt(
  node: SpaceNode,
  file: SpaceRead,
  line?: number,
  link?: SpaceRef,
): SpaceExcerpt {
  const id = node.id;
  const blocked = file.error
    ? spaceError(file.error)
    : node.version && file.version !== node.version
      ? '原文已更新，请重新检查关系'
      : '';
  if (blocked) return { id, detail: '', text: '', error: blocked };
  const draft = file.draft;
  const location = line ?? file.anchorLine;
  const raw = location ? originalLine(file.source, location) : undefined;
  if (location && raw === undefined)
    return {
      id,
      detail: '',
      text: '',
      error: '原文位置已变化，请重新检查关系',
    };
  const ref: SpaceRef = {
    href: link?.href ?? '',
    label: link?.label ?? '',
    heading: link?.heading ?? '',
    line: location ?? 1,
    column: link?.column,
    occurrence: link?.occurrence,
    total: link?.total,
    contextOffset: link?.contextOffset,
    quote: raw,
    fragment: file.fragment ?? '',
    anchorLine: location,
    version: file.version,
  };
  if (line && raw !== undefined)
    return {
      id,
      ref,
      draft,
      detail: '第 ' + line + ' 行' + (link?.label ? ' · ' + link.label : ''),
      text: link?.context || snippet(raw, link?.label),
    };
  if (file.fragment && !file.anchorLine) {
    return {
      id,
      ref: { ...ref, fragment: '' },
      draft,
      detail:
        file.anchorState === 'ambiguous'
          ? '章节重名 · 打开整篇'
          : '章节未找到 · 打开整篇',
      text: '',
    };
  }
  if (raw !== undefined) {
    const text = file.anchorHeading
      ? file.summary || file.anchorHeading
      : raw
          .replace(/<a\s+(?:id|name)\s*=\s*["'][^"']*["']\s*>\s*<\/a>/gi, '')
          .trim() || file.summary;
    return {
      id,
      ref,
      draft,
      detail:
        '第 ' + location + ' 行 · ' + (file.anchorHeading || file.fragment),
      text: snippet(text),
    };
  }
  return { id, ref, draft, detail: '整篇', text: file.summary };
}

/** Read both endpoints through the current permission check, then validate
 * their versions before releasing quotations to the UI or optional AI. */
export async function readSpacePreview(
  index: SpaceIndex,
  model: Relations,
  selected: string | null,
  hovered: string,
  occurrence: number,
  signal: AbortSignal,
  compareUnlinked = false,
): Promise<SpacePreview> {
  const matches = selected
    ? model.neighbors.get(selected)?.get(hovered)
    : undefined;
  const match = matches?.[occurrence];
  const node = model.nodes.get(hovered);
  if (!node) throw new Error('unknown-space-file');
  if (!match) {
    const focus = selected && selected !== hovered && model.nodes.get(selected);
    // This is a user-selected pair, not evidence that the files are linked.
    // Both excerpts must come from authorized, version-checked body text.
    if (compareUnlinked && focus) {
      const [a, b] = await Promise.all([
        index.read(focus.id, focus.id, signal),
        index.read(hovered, hovered, signal),
      ]);
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const first = fileExcerpt(focus, a),
        second = fileExcerpt(node, b);
      if (first.text && second.text) {
        first.detail = second.detail = '正文摘录';
        return { kind: 'compare', first, second, total: 1 };
      }
      return { kind: 'file', first: second, total: 1 };
    }
    const file = await index.read(hovered, hovered, signal);
    return { kind: 'file', first: fileExcerpt(node, file), total: 1 };
  }
  const { from, to } = match;
  const [a, b] = await Promise.all([
    index.read(from, from, signal, '', match.kind === 'common' ? {key: match.key, line: match.left} : undefined),
    index.read(to, to, signal, match.kind === 'link' ? match.ref.fragment : '',
      match.kind === 'common' ? {key: match.key, line: match.right} : undefined),
  ]);
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  const first = fileExcerpt(
    model.nodes.get(from)!,
    a,
    match.kind === 'link' ? match.ref.line : match.left,
    match.kind === 'link' ? match.ref : undefined,
  );
  const second = fileExcerpt(
    model.nodes.get(to)!,
    b,
    match.kind === 'common' ? match.right : undefined,
  );
  // A checked source still proves a broken outgoing link. A changed source
  // cannot substantiate any destination, nor can half a sentence prove a match.
  if (first.error || (match.kind === 'common' && second.error)) {
    const invalidate = (side: SpaceExcerpt) => ({
      id: side.id,
      detail: '',
      text: '',
      error: side.error || '原文已更新，请重新检查关系',
    });
    return {
      kind: match.kind,
      first: invalidate(first),
      second: invalidate(second),
      total: matches?.length ?? 1,
    };
  }
  if (match.kind === 'common') {
    const left = a.verifiedPassage, right = b.verifiedPassage;
    if (!left || left !== right)
      return {
        kind: 'file',
        first: {
          id: hovered,
          text: '',
          detail: '',
          error: '未能核对相同原文，请重新检查关系',
        },
        total: 1,
      };
    for (const side of [first, second]) {
      if (!side.ref?.quote) continue;
      side.ref.passage = left;
      // Keep the original line intact for navigation. Display its sentence
      // without Markdown block-quote or list markers, as in the reader.
      const line = phraseText(side.ref.quote);
      side.text = line.includes(left) ? snippet(line, left) : left;
    }
  }
  return { kind: match.kind, first, second, total: matches?.length ?? 1 };
}
