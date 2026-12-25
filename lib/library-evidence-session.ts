import type { ReaderDocument } from './documents';
import { captureEvidence, type EvidenceVersion } from './selection-ai-evidence';

export type LibraryEvidenceVersion = {
  documentId: string;
  text: string;
  identity: string;
  version: EvidenceVersion;
  libraryLines?:boolean;
};
export const libraryEvidenceIdentity = (doc: ReaderDocument) => JSON.stringify([doc.filePath,doc.fileVersion,doc.association?.generation]);

export async function manuscriptEvidenceVersion(doc:ReaderDocument):Promise<EvidenceVersion> {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([libraryEvidenceIdentity(doc),doc.draft??doc.content])));
  return {documentId:doc.id,revision:'sha256:'+Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join(''),representation:'manuscript'};
}

/** Only an explicit, real reading selection is offered. No whole-library parsing. */
export async function captureLibraryReadingEvidence(doc: ReaderDocument, unit: { text: string; start: number; end: number }) {
  if (doc.structured || doc.formatSource || doc.unloaded || unit.end <= unit.start) throw new Error('evidence-selection-unavailable');
  const text = doc.draft ?? doc.content, source = libraryEvidenceIdentity(doc);
  const version=await manuscriptEvidenceVersion(doc);
  return {
    captured: { documentId:doc.id,text,identity:source,version } satisfies LibraryEvidenceVersion,
    evidence: captureEvidence([{...version,title:doc.displayName??doc.name,
      coverage:{method:'selection',totalUnits:1,examinedUnitIds:['rendered-body'],omitted:['仅覆盖明确选择的正文片段，未检查本篇其余文字及其他资料。']},
      excerpts:[{location:{unitId:'rendered-body'},...unit}]}]),
  };
}

export function currentLibraryEvidenceVersion(captured: LibraryEvidenceVersion, doc: ReaderDocument | undefined, liveText?: string): EvidenceVersion | null {
  if (!doc || doc.unloaded) return null;
  if (doc.structured || doc.formatSource || (liveText ?? doc.draft ?? doc.content) !== captured.text || libraryEvidenceIdentity(doc) !== captured.identity)
    return {...captured.version,revision:'changed-since-capture'};
  return captured.version;
}
