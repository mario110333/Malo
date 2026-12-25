import { normalizeEvidenceSnapshot, type EvidenceFragment, type EvidenceVersion } from './selection-ai-evidence';

const prefix = '#malo-evidence/';

/** Each note points at its own quoted subrange in the immutable source. */
type SourceAnnotation = {id:string; fingerprint:string};
export function noteCitationLink(material: EvidenceVersion, fragment: Pick<EvidenceFragment,'quote'|'location'|'start'>, quote: string, annotation?: SourceAnnotation): string {
  const offset = fragment.quote.indexOf(quote);
  if (!quote || offset < 0 || offset !== fragment.quote.lastIndexOf(quote)) return '';
  const version: EvidenceVersion = { documentId: material.documentId, revision: material.revision,
    representation: material.representation, source: material.source };
  const payload = new TextEncoder().encode(JSON.stringify([version, fragment.location, fragment.start + offset, quote, annotation]));
  const token = btoa(String.fromCharCode(...payload)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
  return `[回到引用位置](${prefix}${token})`;
}

export function readNoteCitation(href: string) {
  if (!href.startsWith(prefix) || href.length > 90_000) throw new Error('invalid-note-citation');
  const token = href.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/u.test(token)) throw new Error('invalid-note-citation');
  const bytes = Uint8Array.from(atob(token.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
  const [version, location, start, quote, sourceAnnotation] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  let annotation:SourceAnnotation|undefined;
  if(sourceAnnotation!=null) {
    if(typeof sourceAnnotation.id!=='string'||!sourceAnnotation.id||sourceAnnotation.id.length>200
      ||typeof sourceAnnotation.fingerprint!=='string'||!sourceAnnotation.fingerprint||sourceAnnotation.fingerprint.length>1000)throw new Error('invalid-note-annotation');
    annotation={id:sourceAnnotation.id,fingerprint:sourceAnnotation.fingerprint};
  }
  const snapshot = normalizeEvidenceSnapshot({ schema: 1,
    materials: [{ ...version, title: version.documentId, coverage: { method: 'selection', totalUnits: null, examinedUnitIds: [location.unitId], omitted: [] } }],
    fragments: [{ id: 'e1', documentId: version.documentId, location, start, end: start + quote.length, quote }],
  });
  return { material: snapshot.materials[0], fragment: snapshot.fragments[0], quote: snapshot.fragments[0].quote, annotation };
}
