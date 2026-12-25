import type { Annotation, TextAnchor } from './annotations';
import { textFingerprint } from './annotations';
import type { ReaderDocument } from './documents';
import type { AnnotationEvidence } from './selection-ai-annotations';

// A local change detector, never a file credential or a navigation permission.
// Hash UTF-16 as stored, including Markdown, whitespace and line endings.
function manuscriptRevision(text: string) {
  let first = 2166136261, second = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return text.length + ':' + (first >>> 0) + ':' + (second >>> 0);
}

function binding(documentId: string, revision: string, anchor: TextAnchor) {
  const { start, quote, fingerprint, prefix, suffix, occurrences } = anchor;
  return manuscriptRevision(JSON.stringify([documentId, revision, start, quote, fingerprint, prefix, suffix, occurrences]));
}

/** Build once per selected source, never once per frame or per keystroke. */
export function annotationSource(documentId: string, text?: string) {
  let revision: string | undefined;
  return (anchor: TextAnchor): TextAnchor => {
    if (text === undefined) return anchor;
    revision ??= 'body-v1:' + manuscriptRevision(text);
    return { ...anchor, source: revision + '/' + binding(documentId, revision, anchor) };
  };
}

// Library documents are replaced on edit. Weak keys do not retain removed drafts.
const revisions = new WeakMap<ReaderDocument, { text: string; revision: string }>();
function revisionOf(doc: ReaderDocument) {
  const text = doc.draft ?? doc.content;
  const cached = revisions.get(doc);
  if (cached?.text === text) return cached.revision;
  const revision = 'body-v1:' + manuscriptRevision(text);
  revisions.set(doc, { text, revision });
  return revision;
}

// A result can stay open while the manuscript changes. Never recompute a long
// document's revision on every keystroke merely to show its old search card.
export function checkedAnnotationRevision(doc: ReaderDocument) {
  if (doc.missing || doc.unloaded || doc.structured) return null;
  if (doc.formatSource) return doc.formatSource.source.byteVersion + ':' + encodeURIComponent(doc.formatSource.parserVersion);
  const cached = revisions.get(doc);
  return cached?.text === (doc.draft ?? doc.content) ? cached.revision : null;
}

const canonical = new WeakMap<ReaderDocument, { text: string; fingerprint: string }>();
function matchesOriginal(doc: ReaderDocument, anchor: TextAnchor, fingerprint: string) {
  const text = doc.content;
  let saved = canonical.get(doc);
  if (saved?.text !== text) {
    saved = { text, fingerprint: textFingerprint(text) };
    canonical.set(doc, saved);
  }
  const end = anchor.start + anchor.quote.length;
  return saved.fingerprint === fingerprint && text.startsWith(anchor.quote, anchor.start)
    && text.slice(Math.max(0, anchor.start - 64), anchor.start).replace(/^[\uDC00-\uDFFF]/, '') === anchor.prefix
    && text.slice(end, end + 64).replace(/[\uD800-\uDBFF]$/, '') === anchor.suffix;
}

/** Only a previously captured source can be current. Never promote a legacy
 * quote because it happens to be unique in the current document. */
export function describeAnnotation(annotation: Annotation, doc: ReaderDocument | undefined): AnnotationEvidence {
  const { documentId, anchor, noteOrigin } = annotation;
  const title = doc?.displayName || doc?.name || `资料 ${documentId}（标题未知）`;
  const result: AnnotationEvidence = {
    title, material: null, location: null, noteOrigin, availability: !doc || doc.missing ? 'missing' : 'unknown',
    ...(doc?.fileVersion && doc.draft === undefined ? { currentRevision: doc.fileVersion } : {}),
  };
  if (!doc || doc.id !== documentId || doc.missing || doc.unloaded || doc.structured || !anchor.quote.trim()) return result;

  let revision: string, current: boolean, unit: string;
  const format = doc.formatSource;
  if (format) {
    // HTML and DOCX have always stored a byte version, parser and canonical UTF-16 offset.
    const match = /^(html|docx)-v1:([\da-f]{64}):([^:]+):(\d+:\d+)$/u.exec(anchor.fingerprint);
    if (!match || match[1] !== format.kind) return result;
    revision = match[2] + ':' + match[3];
    unit = format.kind + '-safe-reflow';
    current = revision === checkedAnnotationRevision(doc) && matchesOriginal(doc, anchor, match[4]);
  } else {
    const match = typeof anchor.source === 'string' && /^(body-v1:\d{1,10}:\d{1,10}:\d{1,10})\/(\d{1,10}:\d{1,10}:\d{1,10})$/u.exec(anchor.source);
    if (!match || match[2] !== binding(documentId, match[1], anchor)) return result;
    revision = match[1];
    unit = 'rendered-body';
    current = revisionOf(doc) === revision;
  }
  const unitId = unit + ':' + anchor.start + '-' + (anchor.start + anchor.quote.length);
  return { ...result, availability: current ? 'current' : 'stale', location: { unitId },
    material: { documentId, title, revision, representation: format ? 'original-text' : 'manuscript',
      coverage: { method: 'selection', totalUnits: null, examinedUnitIds: [unitId], omitted: [] } },
  };
}
