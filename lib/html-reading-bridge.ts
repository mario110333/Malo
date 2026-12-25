import type { SourceVersion } from './document-intelligence';
import type { HtmlReaderSession, ReflowReadingSession } from './html-intake';
import { htmlReadingPosition } from './html-reader-content';

export const HTML_READING_SELECTION_MAX = 12_000;
export type HtmlReadingTarget = Readonly<{
  documentId: string;
  kind: 'html';
  source: Readonly<SourceVersion & { resourceId: string }>;
  parserVersion: string;
  chapterId: string;
  textUnit: 'utf16';
  basis: 'html-safe-reflow';
  from: number;
  to: number;
  quote: string;
}>;
/** Capture exposes only the checked bounded quotation and identity. */
export type HtmlReadingSelection = HtmlReadingTarget;
export type HtmlReadingBridge = Readonly<{
  documentId: string;
  kind: 'html';
  source: HtmlReadingSelection['source'];
  parserVersion: string;
  chapterId: string;
  /** Last real selection held by the existing reading/annotation session. */
  capture: () => HtmlReadingSelection | null;
  /** True means the exact tuple was accepted by this visible reader. */
  reveal: (selection: HtmlReadingTarget) => boolean;
}>;

export function validHtmlReadingSelection(session: ReflowReadingSession, value: { from: number; to: number; quote: string }): boolean {
  try {
    htmlReadingPosition(session.content, session.source.byteVersion, value.from);
    htmlReadingPosition(session.content, session.source.byteVersion, value.to);
    return typeof value.quote === 'string' && value.to > value.from && value.to - value.from <= HTML_READING_SELECTION_MAX && !!value.quote.trim() && session.content.text.slice(value.from, value.to) === value.quote;
  } catch { return false; }
}

/** No registry or second selection state: the workspace supplies its existing
 * selection and lifecycle. Coordinates refer to canonical reflow, never HTML
 * source-code offsets, OOXML locations or printed pages. */
export function createHtmlReadingBridge(options: {
  documentId: string;
  session: HtmlReaderSession;
  isCurrent: () => boolean;
  selection: () => { from: number; to: number; quote: string } | null;
  reveal: (range: { from: number; to: number }) => void;
}): HtmlReadingBridge {
  const { session, documentId } = options;
  const { sourceId, resourceId, byteVersion, byteLength } = session.formatSource.source;
  const source = Object.freeze({ sourceId, resourceId, byteVersion, byteLength });
  const parserVersion = session.formatSource.parserVersion, chapterId = session.content.chapterId;
  return Object.freeze({ documentId, kind: 'html', source, parserVersion, chapterId,
    capture() {
      if (!options.isCurrent()) return null;
      const value = options.selection();
      return value && validHtmlReadingSelection(session, value) ? Object.freeze({ documentId, kind: 'html', source, parserVersion, chapterId, textUnit: 'utf16', basis: 'html-safe-reflow', from: value.from, to: value.to, quote: value.quote }) : null;
    },
    reveal(value: HtmlReadingTarget) {
      if (!options.isCurrent() || !value || value.documentId !== documentId || value.kind !== 'html' || value.textUnit !== 'utf16' || value.basis !== 'html-safe-reflow' || value.parserVersion !== parserVersion || value.chapterId !== chapterId || !value.source ||
        value.source.sourceId !== source.sourceId || value.source.resourceId !== source.resourceId || value.source.byteVersion !== source.byteVersion || value.source.byteLength !== source.byteLength || !validHtmlReadingSelection(session, value)) return false;
      options.reveal({ from: value.from, to: value.to }); return true;
    },
  });
}
