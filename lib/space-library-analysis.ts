import type { ReaderDocument } from './documents';
import type { AnalysisFile } from './space-analysis';
import type { SpaceIndex } from './space-index';

export function isLibraryAnalysisDocument(doc: ReaderDocument) {
  return (
    !!doc.id &&
    !doc.libraryHidden &&
    !doc.unloaded &&
    !doc.missing &&
    !doc.locked &&
    !doc.pendingSave &&
    !doc.structured &&
    !doc.formatSource &&
    !doc.recognition &&
    doc.fileKind !== 'text' &&
    /\.(md|markdown)$/i.test(doc.name) &&
    (!doc.filePath || /\.(md|markdown)$/i.test(doc.filePath))
  );
}

function title(doc: ReaderDocument) {
  const display = doc.displayName?.trim();
  // A library alias may itself be a path. Do not expose folders, even to
  // disambiguate two identical file names in the picker or its tooltips.
  const name =
    display && !/[\\/]|%2f|%5c|file:|[a-z]:/i.test(display)
      ? display
      : doc.name.split(/[\\/]|%2f|%5c/i).pop()!;
  return name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() || '…';
}

// The picker displays and searches AnalysisFile.id as well as its label.
// Keep real IDs (which may contain paths) scoped to this in-memory session.
export function createLibraryAnalysis(
  documents: readonly ReaderDocument[],
  panes: readonly string[],
  t: (text: string) => string,
  liveText: (id: string) => string | undefined | null,
) {
  const slots = new Map<string, number>();
  documents.forEach(({ id }, i) => slots.set(id, slots.has(id) ? -1 : i));
  const entries = new Map<
    string,
    {
      slot: number;
      doc: ReaderDocument;
      id: string;
      path?: string;
      generation?: string;
    }
  >();
  const files: AnalysisFile[] = [];
  const used = new Set<string>();
  const add = (id: string, pane?: string) => {
    const slot = slots.get(id);
    if (slot === undefined || slot < 0) return;
    slots.delete(id);
    const doc = documents[slot];
    if (!isLibraryAnalysisDocument(doc)) return;
    const token = '#' + (files.length + 1);
    let label = (pane ? pane + ' · ' : '') + title(doc);
    // Distinguish equal long titles before the picker truncates the suffix.
    while (used.has(label.normalize('NFKC').toLowerCase()))
      label = token + ' · ' + label;
    used.add(label.normalize('NFKC').toLowerCase());
    files.push({ id: token, label });
    entries.set(token, {
      slot,
      doc,
      id,
      path: doc.filePath,
      generation: doc.association?.generation,
    });
  };
  if (panes.length > 1 && panes[0] !== panes[1]) {
    add(panes[0], t('左栏'));
    add(panes[1], t('右栏'));
  } else if (panes.length) add(panes[0], t('当前文档'));
  for (const id of slots.keys()) add(id);

  function lookup(token: string) {
    const entry = entries.get(token);
    if (
      !entry ||
      documents[entry.slot] !== entry.doc ||
      entry.id !== entry.doc.id ||
      entry.path !== entry.doc.filePath ||
      entry.generation !== entry.doc.association?.generation ||
      !isLibraryAnalysisDocument(entry.doc)
    )
      return;
    return entry.doc;
  }
  const index: Pick<SpaceIndex, 'read'> = {
    async read(from, token, signal) {
      signal?.throwIfAborted();
      const doc = from === token ? lookup(token) : undefined;
      // null indicates an active IME composition or another pending edit.
      const value = doc ? liveText(doc.id) : null;
      const base = { path: token, title: '', summary: '' };
      if (!doc || value === null)
        return { ...base, source: '', error: 'not-opened' };
      return {
        ...base,
        source: value ?? doc.draft ?? doc.content,
        draft:
          doc.draft !== undefined ||
          (value !== undefined && value !== doc.content),
        version: doc.fileVersion,
      };
    },
  };
  return { files, index, documentId: (token: string) => lookup(token)?.id };
}
