/** Shared evidence for questions, extraction and reading notes. No I/O or indexing. */
export type EvidenceVersion = {
  documentId: string;
  revision: string;
  representation: 'manuscript' | 'original-text';
  source?: { sourceId: string; byteVersion: string };
};
export type EvidenceLocation = {
  unitId: string;
  pageIndex?: number; // Real zero-based source page; never inferred from a block ordinal.
  blockId?: string;
  chapter?: string;
};
export type EvidenceCoverage = {
  method: 'read' | 'retrieval' | 'selection';
  totalUnits: number | null;
  examinedUnitIds: readonly string[];
  omitted: readonly string[];
};
export type EvidenceMaterial = EvidenceVersion & {
  title: string;
  coverage: EvidenceCoverage;
};
export type EvidenceFragment = {
  id: string;
  documentId: string;
  location: EvidenceLocation;
  start: number; // UTF-16 offsets in the supplied unit, not in the entire document.
  end: number;
  quote: string;
};
export type EvidenceSnapshot = {
  schema: 1;
  materials: readonly EvidenceMaterial[];
  fragments: readonly EvidenceFragment[];
};
export type EvidenceInput = EvidenceMaterial & {
  excerpts: readonly { location: EvidenceLocation; text: string; start: number; end: number }[];
};
export const EVIDENCE_LIMITS = { materials: 8, fragments: 64, characters: 12000, units: 4096, serialized: 48000 } as const;

function validText(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= maximum;
}
function requireValue(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalid-evidence');
}
export function freezeEvidenceData<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeEvidenceData);
    Object.freeze(value);
  }
  return value;
}
export function sameEvidenceVersion(a: EvidenceVersion, b: EvidenceVersion): boolean {
  return a.documentId === b.documentId && a.revision === b.revision
    && a.representation === b.representation && a.source?.sourceId === b.source?.sourceId
    && a.source?.byteVersion === b.source?.byteVersion;
}
export function evidenceCoverageComplete(coverage: EvidenceCoverage): boolean {
  return coverage.method === 'read' && coverage.totalUnits !== null
    && coverage.totalUnits === coverage.examinedUnitIds.length && coverage.omitted.length === 0;
}

/** Capture only explicitly chosen excerpts. Never truncates a request into apparent full coverage. */
export function captureEvidence(inputs: readonly EvidenceInput[]): EvidenceSnapshot {
  requireValue(Array.isArray(inputs) && inputs.length > 0 && inputs.length <= EVIDENCE_LIMITS.materials);
  const materials: EvidenceMaterial[] = [], fragments: EvidenceFragment[] = [];
  let characters = 0;
  for (const input of inputs) {
    requireValue(input && validText(input.documentId, 200) && validText(input.revision, 256)
      && validText(input.title, 1000) && ['manuscript', 'original-text'].includes(input.representation));
    requireValue(!materials.some(item => item.documentId === input.documentId));
    if (input.source) requireValue(validText(input.source.sourceId, 200)
      && /^[0-9a-f]{64}$/u.test(input.source.byteVersion));
    requireValue(input.representation !== 'original-text' || !!input.source);
    const coverage = input.coverage;
    requireValue(coverage && ['read', 'retrieval', 'selection'].includes(coverage.method)
      && Array.isArray(coverage.examinedUnitIds) && coverage.examinedUnitIds.length <= EVIDENCE_LIMITS.units
      && coverage.examinedUnitIds.every((id: unknown) => validText(id, 200))
      && new Set(coverage.examinedUnitIds).size === coverage.examinedUnitIds.length
      && (coverage.totalUnits === null || (Number.isSafeInteger(coverage.totalUnits)
        && coverage.totalUnits >= coverage.examinedUnitIds.length))
      && Array.isArray(coverage.omitted) && coverage.omitted.length <= 128
      && coverage.omitted.every((reason: unknown) => validText(reason, 1000)));
    requireValue(Array.isArray(input.excerpts));
    materials.push({ documentId: input.documentId, revision: input.revision, representation: input.representation,
      ...(input.source ? { source: { sourceId: input.source.sourceId, byteVersion: input.source.byteVersion } } : {}), title: input.title,
      coverage: { method: coverage.method, totalUnits: coverage.totalUnits,
        examinedUnitIds: [...coverage.examinedUnitIds], omitted: [...coverage.omitted] } });
    for (const excerpt of input.excerpts) {
      requireValue(excerpt && excerpt.location && validText(excerpt.location.unitId, 200)
        && coverage.examinedUnitIds.includes(excerpt.location.unitId)
        && typeof excerpt.text === 'string' && Number.isSafeInteger(excerpt.start)
        && Number.isSafeInteger(excerpt.end) && excerpt.start >= 0
        && excerpt.end > excerpt.start && excerpt.end <= excerpt.text.length);
      const { pageIndex, blockId, chapter } = excerpt.location;
      requireValue((pageIndex === undefined || (Number.isSafeInteger(pageIndex) && pageIndex >= 0))
        && (blockId === undefined || validText(blockId, 200)) && (chapter === undefined || validText(chapter, 1000)));
      // Do not cut an emoji into an isolated UTF-16 surrogate.
      for (const offset of [excerpt.start, excerpt.end]) requireValue(!(offset > 0
        && /[\uD800-\uDBFF]/u.test(excerpt.text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(excerpt.text[offset] ?? '')));
      const quote = excerpt.text.slice(excerpt.start, excerpt.end);
      requireValue(!!quote.trim());
      characters += quote.length;
      requireValue(characters <= EVIDENCE_LIMITS.characters && fragments.length < EVIDENCE_LIMITS.fragments);
      fragments.push({ id: `e${fragments.length + 1}`, documentId: input.documentId,
        location: { unitId: excerpt.location.unitId, ...(pageIndex === undefined ? {} : { pageIndex }),
          ...(blockId === undefined ? {} : { blockId }), ...(chapter === undefined ? {} : { chapter }) },
        start: excerpt.start, end: excerpt.end, quote });
    }
  }
  const snapshot: EvidenceSnapshot = { schema: 1, materials, fragments };
  requireValue(JSON.stringify(snapshot).length <= EVIDENCE_LIMITS.serialized);
  return freezeEvidenceData(snapshot);
}

/** Revalidate a serialized/cross-boundary snapshot and discard undeclared fields before sending. */
export function normalizeEvidenceSnapshot(value: EvidenceSnapshot): EvidenceSnapshot {
  requireValue(value && value.schema === 1 && Array.isArray(value.materials)
    && Array.isArray(value.fragments) && value.fragments.length <= EVIDENCE_LIMITS.fragments);
  const originals: EvidenceFragment[] = [];
  const ids = new Set<string>();
  for (const fragment of value.fragments) {
    requireValue(fragment && validText(fragment.id, 200) && !ids.has(fragment.id)
      && validText(fragment.quote, EVIDENCE_LIMITS.characters) && Number.isSafeInteger(fragment.start)
      && fragment.start >= 0 && Number.isSafeInteger(fragment.end)
      && fragment.end - fragment.start === fragment.quote.length);
    ids.add(fragment.id);
  }
  const clean = captureEvidence(value.materials.map(material => ({ ...material,
    excerpts: value.fragments.filter(fragment => fragment.documentId === material.documentId).map(fragment => {
      originals.push(fragment);
      return { location: fragment.location, text: fragment.quote, start: 0, end: fragment.quote.length };
    }) })));
  requireValue(originals.length === value.fragments.length);
  const snapshot = { ...clean, fragments: clean.fragments.map((fragment, index) => ({ ...fragment,
    id: originals[index].id, start: originals[index].start, end: originals[index].end })) };
  requireValue(JSON.stringify(snapshot).length <= EVIDENCE_LIMITS.serialized);
  return freezeEvidenceData(snapshot);
}

export type EvidenceAvailability = 'current' | 'stale' | 'missing';
export function evidenceAvailability(material: EvidenceMaterial, current: EvidenceVersion | null): EvidenceAvailability {
  return current === null ? 'missing' : sameEvidenceVersion(material, current) ? 'current' : 'stale';
}

/** A citation is a reference into the frozen snapshot, never a provider-authored URL or page number. */
export function resolveEvidenceCitation(snapshot: EvidenceSnapshot, fragmentId: string, quote: string) {
  const fragment = snapshot.fragments.find(item => item.id === fragmentId);
  if (!fragment || !quote.trim() || !fragment.quote.includes(quote)) return null;
  const material = snapshot.materials.find(item => item.documentId === fragment.documentId);
  if (!material) return null;
  return { material, fragment, quote };
}

export function evidenceSourceLabel(material: EvidenceMaterial, location?: EvidenceLocation): string {
  return [material.title, `资料ID ${material.documentId}`, `版本 ${material.revision}`,
    ...(material.source ? [`原件 ${material.source.byteVersion}`] : []),
    ...(location?.pageIndex === undefined ? [] : [`第 ${location.pageIndex + 1} 页`]),
    ...(location?.chapter ? [`章节 ${location.chapter}`] : []),
    ...(location?.blockId ? [`块 ${location.blockId}`] : []),
    ...(location ? [`位置 ${location.unitId}`] : [])].join(' · ');
}
