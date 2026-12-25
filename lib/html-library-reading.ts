import { changeHighlight, createTextAnchor, type Annotation, type AnnotationColor, type TextAnchor } from './annotations';
import { htmlReadingPosition } from './html-reader-content';
import { createHtmlIntake, createPortableHtml, reopenHtml, type HtmlReaderSession, type ReflowReadingSession, type SelectedHtmlResource } from './html-intake';
import { validateHtmlFormatSource, type HtmlFormatSource } from './format-source';
import { hashBytes, type DraftResource } from './structured-draft-store';
import { libraryResourceIds } from './library-resource-roots';
import type { ReaderStorage } from './reader-storage';
import type { ReaderDocument } from './documents';

/** Position is deliberately excluded: a pending resource selection must not
 * reject an unrelated scroll update, or replay an older scroll position. */
export function htmlFormatIdentity(source: HtmlFormatSource): string {
  const { position: _position, ...identity } = source;
  return JSON.stringify(identity);
}

export type AnnotationReading = ReflowReadingSession & {
  formatSource:{ kind:'html'|'docx'; parserVersion:string };
};
function prefix(session: AnnotationReading) {
  return `${session.formatSource.kind}-v1:${session.source.byteVersion}:${encodeURIComponent(session.formatSource.parserVersion)}:`;
}
function unscoped(session: AnnotationReading, anchor: TextAnchor): TextAnchor | null {
  const scope = prefix(session);
  return anchor.fingerprint.startsWith(scope) ? { ...anchor, fingerprint: anchor.fingerprint.slice(scope.length) } : null;
}
function scoped(session: AnnotationReading, anchor: TextAnchor): TextAnchor {
  // Context is at most 64 UTF-16 units, without orphaning an emoji at an edge.
  const before = anchor.prefix.replace(/^[\uDC00-\uDFFF]/, ''), after = anchor.suffix.replace(/[\uD800-\uDBFF]$/, '');
  return { ...anchor, prefix: before, suffix: after, fingerprint: prefix(session) + anchor.fingerprint };
}
export function htmlSelectionAnchor(session: AnnotationReading, selection: { from: number; to: number; quote: string }): TextAnchor {
  const { from, to, quote } = selection;
  htmlReadingPosition(session.content, session.source.byteVersion, from);
  htmlReadingPosition(session.content, session.source.byteVersion, to);
  if (to <= from || to - from > 5000 || !quote.trim() || session.content.text.slice(from, to) !== quote) throw new Error('invalid-html-selection');
  return scoped(session, createTextAnchor(session.content.text, from, to));
}
export function resolveHtmlAnnotation(session: AnnotationReading, anchor: TextAnchor): number | null {
  const fixed = unscoped(session, anchor);
  if (!fixed) return null;
  // Same original hash + parser identity means the canonical text is fixed.
  // Resolve the saved offset exactly, without searching repeated quotes or
  // recomputing a whole-document fingerprint for every annotation.
  const from = fixed.start;
  if (!fixed.quote || session.content.text.slice(from, from + fixed.quote.length) !== fixed.quote) return null;
  try {
    htmlReadingPosition(session.content, session.source.byteVersion, from);
    htmlReadingPosition(session.content, session.source.byteVersion, from + anchor.quote.length);
    return from;
  } catch { return null; }
}

/** Reuse the existing split/toggle implementation only for this exact HTML
 * version. Legacy or other-version annotations remain retained and unlinked. */
export function changeHtmlHighlight(items: Annotation[], documentId: string, session: AnnotationReading, anchor: TextAnchor, color: AnnotationColor | null, mode: 'toggle' | 'set' = 'toggle'): Annotation[] {
  const fixed = unscoped(session, anchor);
  if (!fixed || resolveHtmlAnnotation(session, anchor) === null) return items;
  const current: Annotation[] = [], retained: Annotation[] = [];
  for (const item of items) {
    const original = item.documentId === documentId ? unscoped(session, item.anchor) : null;
    if (original) current.push({ ...item, anchor: original }); else retained.push(item);
  }
  return [...retained, ...changeHighlight(current, documentId, fixed, color, { text: session.content.text, segments: [] }, mode)
    .map(item => ({ ...item, anchor: scoped(session, item.anchor) }))];
}

export type HtmlResourceUpdate = {
  expectedIdentity: string;
  formatSource: HtmlFormatSource;
  content: string;
  resources: DraftResource[];
};

/** Explicit File/Blob selections only. Never guesses a directory or reads an
 * href on disk. Existing resources and the untouched original are rechecked. */
export async function prepareHtmlResourceUpdate(source: unknown, resources: DraftResource[], selected: SelectedHtmlResource[], signal?: AbortSignal): Promise<HtmlResourceUpdate> {
  validateHtmlFormatSource(source);
  if (!selected.length || selected.length > 999) throw new Error('invalid-html-resource-selection');
  const session = await reopenHtml(source, resources, { signal });
  const allowed = new Set(session.content.resources.flatMap(reference => reference.path ? [reference.path] : []));
  const chosen = new Map<string, Blob>();
  for (const item of selected) {
    if (!allowed.has(item.path) || chosen.has(item.path) || !(item.bytes instanceof Blob)) throw new Error('invalid-html-resource-selection');
    chosen.set(item.path, item.bytes);
  }
  for (const item of source.resources) {
    if (item.path.startsWith('__malo_inline__/') || chosen.has(item.path)) continue;
    const bytes = resources.find(resource => resource.id === item.resourceId)?.bytes;
    if (!bytes) throw new Error('html-resource-changed');
    chosen.set(item.path, bytes);
  }
  const original = resources.find(resource => resource.id === source.source.resourceId)!;
  const prepared = await createHtmlIntake(original.bytes, {
    sourceId: source.source.sourceId, resourceId: source.source.resourceId, name: session.content.title,
    selectedResources: [...chosen].map(([path, bytes]) => ({ path, bytes })), signal,
  });
  // A failed replacement cannot silently remove an already accepted image.
  for (const path of chosen.keys()) if (!prepared.formatSource.resources.some(resource => resource.path === path)) throw new Error('html-resource-not-readable');
  if (prepared.formatSource.source.byteVersion !== source.source.byteVersion || prepared.content !== session.content.text) throw new Error('html-source-changed');
  return { expectedIdentity: htmlFormatIdentity(source), formatSource: prepared.formatSource, content: prepared.content, resources: prepared.resources };
}

export type HtmlAnnotationState = {
  documentId: string;
  byteVersion: string;
  unresolved: Set<string>;
  jump: (id: string) => void;
};
export type HtmlPortablePayload = {
  documentId: string;
  expectedIdentity: string;
  source: HtmlFormatSource['source'];
  name: string;
  bytes: Blob;
  byteLength: number;
  byteVersion: string;
  missingResources: string[];
};

export async function prepareHtmlPortablePayload(documentId: string, name: string, session: HtmlReaderSession, options: { allowMissingResources?: boolean; signal?: AbortSignal } = {}): Promise<HtmlPortablePayload> {
  const artifact = await createPortableHtml(session, options);
  const byteVersion = await hashBytes(artifact.bytes);
  options.signal?.throwIfAborted();
  return { documentId, expectedIdentity: htmlFormatIdentity(session.formatSource), source: { ...session.formatSource.source },
    name: name.replace(/\.[^.]+$/, '') + '.html', bytes: artifact.bytes, byteLength: artifact.bytes.size, byteVersion,
    missingResources: artifact.missingResources };
}

/** Adapter for the existing output dialog: exact captured source, root lease
 * before the first async read, no hidden reader or disk/network fallback. */
export async function prepareStoredHtmlPortable(doc: ReaderDocument, storage: ReaderStorage, options: { allowMissingResources?: boolean; signal?: AbortSignal } = {}): Promise<HtmlPortablePayload> {
  options.signal?.throwIfAborted();
  validateHtmlFormatSource(doc.formatSource);
  const source = structuredClone(doc.formatSource), release = storage.protectResources(libraryResourceIds([doc]));
  try {
    const resources = await storage.resourcesFor({ imported: [doc] });
    const session = await reopenHtml(source, resources, { signal: options.signal });
    return await prepareHtmlPortablePayload(doc.id, doc.name, session, options);
  } finally { release(); }
}
