import { documentPathKey, type ReaderDocument } from './documents';

const nameKey = (doc: ReaderDocument) => (doc.displayName || doc.name).toLocaleLowerCase();
export type DocumentOpenContext = { left: string; right: string; focus: 'left' | 'right' };

/** Metadata only: the recent menu and its library continuation use the same query. */
export function documentMatchesQuery(doc: ReaderDocument, query: string): boolean {
  return `${doc.displayName??''} ${doc.name} ${documentSourcePath(doc) ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase());
}

export function documentOpenLabel(id: string, context: DocumentOpenContext, docs: readonly ReaderDocument[], sources: Map<string, string>, t: (key: string, values?: Record<string, string | number>) => string): string {
  const existing = context.left === id ? 'left' : context.right === id ? 'right' : undefined;
  const side = existing ?? context.focus;
  const target = docs.find(doc => doc.id === (existing ? id : context[side]));
  const name = target ? `${target.displayName || target.name}${sources.get(target.id) ? ` · ${sources.get(target.id)}` : ''}` : t('未打开资料');
  return t(existing ? side === 'left' ? '进入左篇：{name}' : '进入右篇：{name}' : side === 'left' ? '替换左篇：{name}' : '替换右篇：{name}', { name });
}

/** Only a current association (including legacy local records) denotes a live source. */
export function documentSourcePath(doc: ReaderDocument): string | undefined {
  return doc.filePath || (doc.assetRoot && documentPathKey(doc) ? `${doc.assetRoot}/${doc.name}` : undefined);
}

function parentDirectory(path: string) {
  const normalized = path.replace(/\\/g, '/').replace(/([^/])\/{2,}/g, '$1/').replace(/\/+$/, '');
  const end = normalized.lastIndexOf('/');
  const parent = end === 0 ? '/' : end > 0 ? normalized.slice(0, end) : normalized;
  const display = /^[a-z]:$/i.test(parent) ? `${parent}/` : parent;
  return { display, parts: display.split('/').filter(Boolean) };
}

/** Batch calculation keeps large library lists from rescanning every same-name group per row. */
export function documentSourceLabels(docs: readonly ReaderDocument[], t: (key: string) => string): Map<string, string> {
  const labels = new Map<string, string>();
  const groups = new Map<string, { doc: ReaderDocument; directory: ReturnType<typeof parentDirectory> }[]>();
  for (const doc of docs) {
    const path = documentSourcePath(doc);
    if (!path) {
      labels.set(doc.id, t(doc.sourceKind === 'built-in' || doc.origin === '内置' ? '内置内容' : '独立副本'));
      continue;
    }
    const key = nameKey(doc);
    const group = groups.get(key) ?? [];
    group.push({ doc, directory: parentDirectory(path) });
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    // Duplicate legacy records keep their IDs. The same source need not receive a fabricated location.
    const directories = new Map(group.map(({ directory }) => [directory.display.toLocaleLowerCase(), directory]));
    const suffixCounts = new Map<string, number>();
    for (const { parts } of directories.values()) {
      for (let length = 1; length <= parts.length; length++) {
        const suffix = parts.slice(-length).join('/').toLocaleLowerCase();
        suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
      }
    }
    for (const { doc, directory } of group) {
      const { display, parts } = directory;
      let label = display;
      for (let length = 1; length <= parts.length; length++) {
        const suffix = parts.slice(-length).join('/');
        if (suffixCounts.get(suffix.toLocaleLowerCase()) === 1) {
          label = length === parts.length ? display : suffix;
          break;
        }
      }
      labels.set(doc.id, label);
    }
  }
  return labels;
}

/** The shortest parent-directory suffix that distinguishes this file's visible name. */
export function documentSourceLabel(doc: ReaderDocument, docs: readonly ReaderDocument[], t: (key: string) => string): string {
  const peers = docs.some(peer => peer.id === doc.id) ? docs : [...docs, doc];
  return documentSourceLabels(peers, t).get(doc.id)!;
}
