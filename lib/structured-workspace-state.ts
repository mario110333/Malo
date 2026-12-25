import type { SourceVersion, StructuredContent } from './document-intelligence';
import { validateSourceVersion } from './document-intelligence';

export type StructuredSelectionBookmark = {
  kind: 'text' | 'node';
  anchor: { blockId: string; offset: number };
  head: { blockId: string; offset: number };
};
export type StructuredWorkspaceState = {
  schema: 1;
  materialId: string;
  mode: 'read' | 'edit' | 'proofread' | 'original';
  source: SourceVersion | null;
  sources: { source: SourceVersion; pageIndex: number; scrollTop: number }[];
  selectedBlockId: string | null;
  locationIndex: number | null;
  selection: StructuredSelectionBookmark | null;
  draftScroll: { normal: number; proofread: number };
  panel: boolean;
  narrowTab: 'original' | 'draft';
};
export const sourceVersionKey = (source: SourceVersion) =>
  JSON.stringify([source.sourceId, source.byteVersion, source.byteLength]);
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const id = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 200;
const scroll = (value: unknown) =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 100_000_000;
export function validateStructuredWorkspaceState(
  value: unknown,
  materialId: string,
): asserts value is StructuredWorkspaceState {
  if (
    !object(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'schema',
          'materialId',
          'mode',
          'source',
          'sources',
          'selectedBlockId',
          'locationIndex',
          'selection',
          'draftScroll',
          'panel',
          'narrowTab',
        ].includes(key),
    ) ||
    value.schema !== 1 ||
    value.materialId !== materialId ||
    !['read', 'edit', 'proofread', 'original'].includes(String(value.mode)) ||
    !['original', 'draft'].includes(String(value.narrowTab)) ||
    typeof value.panel !== 'boolean' ||
    !(value.selectedBlockId === null || id(value.selectedBlockId)) ||
    !(
      value.locationIndex === null ||
      (Number.isSafeInteger(value.locationIndex) &&
        Number(value.locationIndex) >= 0 &&
        Number(value.locationIndex) < 1000)
    ) ||
    !object(value.draftScroll) ||
    Object.keys(value.draftScroll).some(
      (key) => !['normal', 'proofread'].includes(key),
    ) ||
    !scroll(value.draftScroll.normal) ||
    !scroll(value.draftScroll.proofread) ||
    !Array.isArray(value.sources) ||
    value.sources.length > 32
  )
    throw new Error('invalid-structured-workspace-state');
  if (value.source !== null) validateSourceVersion(value.source);
  const identities = new Set<string>();
  for (const item of value.sources) {
    if (
      !object(item) ||
      Object.keys(item).some(
        (key) => !['source', 'pageIndex', 'scrollTop'].includes(key),
      ) ||
      !Number.isSafeInteger(item.pageIndex) ||
      Number(item.pageIndex) < 0 ||
      !scroll(item.scrollTop)
    )
      throw new Error('invalid-structured-workspace-state');
    validateSourceVersion(item.source);
    const key = sourceVersionKey(item.source as SourceVersion);
    if (identities.has(key))
      throw new Error('invalid-structured-workspace-state');
    identities.add(key);
  }
  if (value.selection !== null) {
    const selection = value.selection;
    if (
      !object(selection) ||
      Object.keys(selection).some(
        (key) => !['kind', 'anchor', 'head'].includes(key),
      ) ||
      !['text', 'node'].includes(String(selection.kind))
    )
      throw new Error('invalid-structured-workspace-state');
    for (const point of [selection.anchor, selection.head])
      if (
        !object(point) ||
        Object.keys(point).some(
          (key) => !['blockId', 'offset'].includes(key),
        ) ||
        !id(point.blockId) ||
        !Number.isSafeInteger(point.offset) ||
        Number(point.offset) < 0 ||
        Number(point.offset) > 10_000_000
      )
        throw new Error('invalid-structured-workspace-state');
  }
}
/** Restore identities, never map an absent source/block by its ordinal. */
export function restoreStructuredWorkspaceState(
  value: StructuredWorkspaceState | undefined,
  content: StructuredContent,
  sources: SourceVersion[],
  defaultMode: StructuredWorkspaceState['mode'],
): StructuredWorkspaceState {
  const retained = new Set(sources.map(sourceVersionKey)),
    blocks = new Set<string>();
  const visit = (items: StructuredContent['blocks']) => {
    for (const block of items) {
      blocks.add(block.id);
      if (block.kind === 'table')
        block.cells.forEach((cell) => visit(cell.blocks));
    }
  };
  visit(content.blocks);
  if (value) validateStructuredWorkspaceState(value, content.materialId);
  const source =
    value?.source && retained.has(sourceVersionKey(value.source))
      ? value.source
      : (sources[0] ?? null);
  const selectedBlockId =
    value?.selectedBlockId && blocks.has(value.selectedBlockId)
      ? value.selectedBlockId
      : (content.blocks[0]?.id ?? null);
  const selection =
    value?.selection &&
    blocks.has(value.selection.anchor.blockId) &&
    blocks.has(value.selection.head.blockId)
      ? value.selection
      : null;
  return structuredClone({
    schema: 1,
    materialId: content.materialId,
    mode: value?.mode === 'original' && !sources.length ? defaultMode : value?.mode ?? defaultMode,
    source,
    sources:
      value?.sources.filter((item) =>
        retained.has(sourceVersionKey(item.source)),
      ) ?? [],
    selectedBlockId,
    locationIndex:
      selectedBlockId === value?.selectedBlockId &&
      source &&
      value?.source &&
      sourceVersionKey(source) === sourceVersionKey(value.source)
        ? (value?.locationIndex ?? null)
        : null,
    selection,
    draftScroll: value?.draftScroll ?? { normal: 0, proofread: 0 },
    panel: value?.panel ?? false,
    narrowTab: value?.narrowTab ?? 'draft',
  });
}
