import {
  draftFromRecognition,
  type RecognitionPage,
  type StructuredBlock,
} from './document-intelligence';
import type { DraftResource, DraftSnapshot } from './structured-draft-store';
import type { ReaderDocument } from './documents';
import {
  libraryRecognitionVersions,
  retainedLibrarySources,
} from './library-structured';

export type StructuredVersion = {
  key: string;
  label: string;
  snapshot: DraftSnapshot;
  pages?: RecognitionPage[];
  record?: unknown;
  unavailablePages: number[];
  savedAt?: number;
};
export type StructuredDifference = {
  key: string;
  kind: 'added' | 'removed' | 'changed' | 'moved' | 'metadata';
  before?: StructuredBlock;
  after?: StructuredBlock;
  beforeIndex?: number;
  afterIndex?: number;
  matchedBy?: 'id' | 'source';
  fields: string[];
  beforeData?: unknown;
  afterData?: unknown;
};
const serialized = (value: unknown) => JSON.stringify(value);
export function structuredVersions(
  doc: ReaderDocument,
  working: DraftSnapshot,
): StructuredVersion[] {
  const retainedSources = retainedLibrarySources(doc);
  const versions: StructuredVersion[] = [
    {
      key: 'current',
      label: '当前校订稿',
      snapshot: structuredClone(working),
      unavailablePages: [],
      savedAt: doc.structured?.updatedAt,
    },
  ];
  if (doc.structured?.saved)
    versions.push({
      key: 'saved',
      label: '已保存校订稿',
      snapshot: structuredClone(doc.structured.saved),
      unavailablePages: [],
      savedAt: doc.structured.savedAt ?? undefined,
    });
  for (const [index, entry] of (doc.structured?.history ?? []).entries())
    versions.push({ key: `history:${entry.id}`, label: `历史版本 ${index + 1}`, snapshot: structuredClone(entry.snapshot), savedAt: entry.savedAt, record: { revision: entry.revision, savedAt: entry.savedAt }, unavailablePages: [] });
  if (doc.recognition)
    for (const [index, version] of libraryRecognitionVersions(
      doc.recognition,
    ).entries()) {
      const blocks: StructuredBlock[] = [],
        unavailablePages: number[] = [];
      for (const page of version.candidates) {
        try {
          blocks.push(...draftFromRecognition([page]).blocks);
        } catch {
          unavailablePages.push(page.pageIndex);
        }
      }
      const materialId = working.content.materialId;
      const sources = retainedSources.filter(
        (source) =>
          source.sourceId === version.task.spec.source.sourceId &&
          source.byteVersion === version.task.spec.source.byteVersion,
      );
      const resourceIds = new Set(sources.map((source) => source.resourceId));
      const images = (block: StructuredBlock) => {
        if (block.kind === 'image') resourceIds.add(block.resourceId);
        if (block.kind === 'table')
          block.cells.forEach((cell) => cell.blocks.forEach(images));
      };
      blocks.forEach(images);
      versions.push({
        key: `recognition:${version.task.id}`,
        label: `识别版本 ${index + 1}`,
        snapshot: {
          sources,
          resourceIds: [...resourceIds],
          content: { schema: 1, materialId, blocks },
        },
        pages: structuredClone(version.candidates),
        record: structuredClone({
          task: version.task,
          options: version.options,
        }),
        unavailablePages,
      });
    }
  if (doc.recognition?.accepted.length) {
    const pages = structuredClone(doc.recognition.accepted),
      blocks: StructuredBlock[] = [],
      unavailablePages: number[] = [];
    for (const page of pages) {
      try {
        blocks.push(...draftFromRecognition([page]).blocks);
      } catch {
        unavailablePages.push(page.pageIndex);
      }
    }
    const sources = retainedSources.filter((source) =>
      pages.some(
        (page) =>
          page.source.sourceId === source.sourceId &&
          page.source.byteVersion === source.byteVersion &&
          page.source.byteLength === source.byteLength,
      ),
    );
    const resourceIds = new Set(sources.map((source) => source.resourceId));
    const images = (block: StructuredBlock) => {
      if (block.kind === 'image') resourceIds.add(block.resourceId);
      if (block.kind === 'table')
        block.cells.forEach((cell) => cell.blocks.forEach(images));
    };
    blocks.forEach(images);
    versions.push({
      key: 'accepted',
      label: '已采纳识别结果',
      snapshot: {
        content: { schema: 1, materialId: working.content.materialId, blocks },
        sources: structuredClone(sources),
        resourceIds: [...resourceIds],
      },
      pages,
      unavailablePages,
    });
  }
  for (const [index, source] of retainedSources.entries())
    versions.push({
      key: `original:${JSON.stringify([source.sourceId, source.byteVersion, source.byteLength, source.resourceId])}`,
      label: `原件版本 ${index + 1}`,
      snapshot: {
        content: {
          schema: 1,
          materialId: working.content.materialId,
          blocks: [],
        },
        sources: [structuredClone(source)],
        resourceIds: [source.resourceId],
      },
      record: {
        kind: 'original',
        byteVersion: source.byteVersion,
        byteLength: source.byteLength,
      },
      unavailablePages: [],
    });
  return versions;
}
function sourceKey(block: StructuredBlock) {
  // Only unique exact byte-version + page/geometry/region identities can pair
  // independent machine blocks. New bytes and duplicate regions stay unpaired.
  return block.sources.length ? serialized([block.kind, block.sources]) : null;
}
function fieldChanges(before: StructuredBlock, after: StructuredBlock) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter(
    (key) =>
      key !== 'id' &&
      serialized(Reflect.get(before, key)) !==
        serialized(Reflect.get(after, key)),
  );
}
function unmoved(sequence: number[]) {
  // LIS avoids marking every following block moved after an insertion.
  const tails: number[] = [],
    indices: number[] = [],
    parents = Array.from({ length: sequence.length }, () => -1);
  sequence.forEach((value, index) => {
    let lo = 0,
      hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    if (lo) parents[index] = indices[lo - 1];
    tails[lo] = value;
    indices[lo] = index;
  });
  const result = new Set<number>();
  let index = indices.at(-1) ?? -1;
  while (index >= 0) {
    result.add(index);
    index = parents[index];
  }
  return result;
}
/** Complete top-level inventory; nested structure is preserved in each object. */
export function compareStructuredVersions(
  before: StructuredVersion,
  after: StructuredVersion,
  resources: readonly DraftResource[],
): StructuredDifference[] {
  if (before.snapshot.content.materialId !== after.snapshot.content.materialId)
    throw new Error('version-comparison-material-mismatch');
  const left = before.snapshot.content.blocks,
    right = after.snapshot.content.blocks;
  const oldById = new Map(left.map((block, index) => [block.id, index]));
  const pairs = new Map<number, { index: number; by: 'id' | 'source' }>(),
    used = new Set<number>();
  right.forEach((block, index) => {
    const old = oldById.get(block.id);
    // Recognition-local IDs are not identities across runs. Human snapshots
    // retain fixed identities; a machine pairing also needs the same source.
    const fixed = (!before.pages && !after.pages) || before.key === after.key;
    if (
      old !== undefined &&
      (fixed ||
        (sourceKey(block) !== null &&
          sourceKey(block) === sourceKey(left[old])))
    ) {
      pairs.set(index, { index: old, by: fixed ? 'id' : 'source' });
      used.add(old);
    }
  });
  const regions = (blocks: StructuredBlock[], excluded: Set<number>) => {
    const map = new Map<string, number[]>();
    blocks.forEach((block, index) => {
      if (excluded.has(index)) return;
      const key = sourceKey(block);
      if (key) {
        const indices = map.get(key);
        if (indices) indices.push(index);
        else map.set(key, [index]);
      }
    });
    return map;
  };
  const oldRegions = regions(left, used),
    newRegions = regions(right, new Set(pairs.keys()));
  for (const [key, values] of newRegions) {
    const old = oldRegions.get(key);
    if (old?.length === 1 && values.length === 1) {
      pairs.set(values[0], { index: old[0], by: 'source' });
      used.add(old[0]);
    }
  }
  const ordered = [...pairs].sort((a, b) => a[0] - b[0]);
  const stable = unmoved(ordered.map(([, pair]) => pair.index));
  const moved = new Set(
    ordered.filter((_, index) => !stable.has(index)).map(([index]) => index),
  );
  const changes: StructuredDifference[] = [];
  left.forEach((block, index) => {
    if (!used.has(index))
      changes.push({
        key: `removed:${block.id}`,
        kind: 'removed',
        before: block,
        beforeIndex: index,
        fields: ['content'],
      });
  });
  right.forEach((block, index) => {
    const pair = pairs.get(index);
    if (!pair) {
      changes.push({
        key: `added:${block.id}`,
        kind: 'added',
        after: block,
        afterIndex: index,
        fields: ['content'],
      });
      return;
    }
    const original = left[pair.index],
      fields = fieldChanges(original, block);
    if (moved.has(index)) fields.push('order');
    if (fields.length)
      changes.push({
        key: `paired:${block.id}`,
        kind: fields.some((field) => field !== 'order') ? 'changed' : 'moved',
        before: original,
        after: block,
        beforeIndex: pair.index,
        afterIndex: index,
        fields,
        matchedBy: pair.by,
      });
  });
  const resourceDetails = (snapshot: DraftSnapshot) =>
    snapshot.resourceIds.map((id) => {
      const resource = resources.find((resource) => resource.id === id);
      return {
        id,
        byteVersion: resource?.byteVersion ?? null,
        role: resource?.role ?? null,
        mediaType: resource?.mediaType ?? null,
      };
    });
  for (const [key, oldValue, newValue] of [
    ['sources', before.snapshot.sources, after.snapshot.sources],
    [
      'resources',
      resourceDetails(before.snapshot),
      resourceDetails(after.snapshot),
    ],
    ['recognition-pages', before.pages, after.pages],
    ['version-record', before.record, after.record],
  ] as const)
    if (serialized(oldValue) !== serialized(newValue))
      changes.push({
        key,
        kind: 'metadata',
        fields: [key],
        beforeData: oldValue ?? null,
        afterData: newValue ?? null,
      });
  return changes;
}
