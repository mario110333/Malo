import type { ReaderDocument } from './documents';
import type { HtmlReadingSelection, HtmlReadingTarget } from './html-reading-bridge';
import { EVIDENCE_LIMITS, captureEvidence, freezeEvidenceData, normalizeEvidenceSnapshot, sameEvidenceVersion,
  type EvidenceVersion, type resolveEvidenceCitation } from './selection-ai-evidence';

export type LibraryHtmlEvidenceVersion = Readonly<{
  documentId: string;
  selection: HtmlReadingTarget;
  version: EvidenceVersion;
}>;
type Citation = NonNullable<ReturnType<typeof resolveEvidenceCitation>>;
const unitId = (selection: HtmlReadingTarget) => 'html-safe-reflow:' + selection.chapterId;
function sourceMatches(selection: HtmlReadingTarget, doc: ReaderDocument) {
  const format = doc.formatSource, source = format?.source;
  return doc.id === selection.documentId && format?.kind === 'html' && format.parserVersion === selection.parserVersion
    && !!source && source.sourceId === selection.source.sourceId && source.resourceId === selection.source.resourceId
    && source.byteVersion === selection.source.byteVersion && source.byteLength === selection.source.byteLength;
}

/** The visible F bridge validates the quote against canonical text. This
 * consumer keeps its exact tuple/offsets, without retaining or parsing a body. */
export async function captureLibraryHtmlEvidence(doc: ReaderDocument, input: HtmlReadingSelection) {
  if (!input || input.kind !== 'html' || input.textUnit !== 'utf16' || input.basis !== 'html-safe-reflow' || !input.source || !sourceMatches(input, doc)
    || doc.unloaded || !Number.isSafeInteger(input.from) || input.from < 0 || !Number.isSafeInteger(input.to)
    || typeof input.quote !== 'string' || !input.quote.trim() || input.to - input.from !== input.quote.length || input.quote.length > EVIDENCE_LIMITS.characters
    || typeof input.chapterId !== 'string' || !input.chapterId.trim() || input.chapterId.length > 180
    || !Number.isSafeInteger(input.source.byteLength) || input.source.byteLength < 1) throw new Error('html-evidence-unavailable');
  const selection:HtmlReadingTarget = freezeEvidenceData({documentId:input.documentId,kind:input.kind,source:{...input.source},parserVersion:input.parserVersion,
    chapterId:input.chapterId,textUnit:input.textUnit,basis:input.basis,from:input.from,to:input.to,quote:input.quote});
  const title = doc.displayName ?? doc.name;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([
    selection.kind, selection.source.sourceId, selection.source.resourceId, selection.source.byteVersion, selection.source.byteLength,
    selection.parserVersion, selection.chapterId, selection.textUnit, selection.basis,
  ])));
  const revision = 'html-reflow-sha256:' + Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  const version: EvidenceVersion = { documentId: selection.documentId, revision, representation: 'original-text',
    source: { sourceId: selection.source.sourceId, byteVersion: selection.source.byteVersion } };
  const snapshot = captureEvidence([{ ...version, title,
    coverage: { method: 'selection', totalUnits: null, examinedUnitIds: [unitId(selection)],
      omitted: ['仅覆盖HTML安全重排的明确选区；图片、原始代码、其余文字和其他资料未发送。'] },
    excerpts: [{ location: { unitId: unitId(selection) }, text:selection.quote, start:0, end:selection.quote.length }],
  }]);
  const evidence=normalizeEvidenceSnapshot({...snapshot,fragments:snapshot.fragments.map(fragment=>({...fragment,start:selection.from,end:selection.to}))});
  return { captured: freezeEvidenceData({ documentId: selection.documentId, selection, version }) satisfies LibraryHtmlEvidenceVersion, evidence };
}

export function currentLibraryHtmlEvidenceVersion(captured: LibraryHtmlEvidenceVersion, doc: ReaderDocument | undefined): EvidenceVersion | null {
  if (!doc || doc.unloaded) return null;
  return sourceMatches(captured.selection, doc) ? captured.version : { ...captured.version, revision: 'changed-since-capture' };
}

/** Return the captured canonical UTF16 subrange; never search for a repeated
 * phrase or substitute source-code offsets, a printed page, or a newer file. */
export function libraryHtmlEvidenceLocator(captured: LibraryHtmlEvidenceVersion, target: Citation, doc: ReaderDocument | undefined): HtmlReadingTarget | null {
  const { material, fragment, quote } = target, selection = captured.selection;
  if (currentLibraryHtmlEvidenceVersion(captured, doc)?.revision !== captured.version.revision || !sameEvidenceVersion(material, captured.version)
    || fragment.documentId !== captured.documentId || fragment.start !== selection.from || fragment.end !== selection.to || fragment.quote !== selection.quote
    || fragment.location.unitId !== unitId(selection) || fragment.location.pageIndex !== undefined || fragment.location.chapter !== undefined || fragment.location.blockId !== undefined
    || !quote.trim()) return null;
  const offset = selection.quote.indexOf(quote);
  return offset < 0 || offset !== selection.quote.lastIndexOf(quote) ? null : freezeEvidenceData({ ...selection, from: selection.from + offset, to: selection.from + offset + quote.length, quote });
}
