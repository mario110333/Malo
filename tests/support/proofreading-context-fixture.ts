import { mainLibraryFixture } from './main-library-fixture';
import {
  hashBytes,
  type DraftResource,
} from '../../lib/structured-draft-store';
import { openOriginalSource } from '../../lib/original-source';
import { emptyWorkspace } from '../../lib/library-workspace';

export async function proofreadingContextFixture(
  pdfBytes: number[],
  malformed = false,
) {
  const { snapshot, resources } = await mainLibraryFixture();
  const bytes = new Blob([new Uint8Array(pdfBytes)], {
      type: 'application/pdf',
    }),
    byteVersion = await hashBytes(bytes);
  const pdf = await openOriginalSource(bytes, {
    sourceId: 'source-pdf',
    name: '多来源原件.pdf',
  });
  let geometry;
  try {
    geometry = await pdf.geometry(1);
  } finally {
    await pdf.dispose();
  }
  const version = {
    sourceId: 'source-pdf',
    byteVersion,
    byteLength: bytes.size,
  };
  const resource: DraftResource = {
    id: 'original-pdf',
    role: 'original',
    bytes,
    byteVersion,
    mediaType: 'application/pdf',
  };
  resources.push(resource);
  const doc = snapshot.imported[0];
  for (const draft of [doc.structured!.saved!, doc.structured!.working!]) {
    draft.sources.push({ ...version, resourceId: resource.id });
    draft.resourceIds.push(resource.id);
    draft.content.blocks.push({
      id: 'pdf-paragraph',
      kind: 'paragraph',
      text: 'PDF 第二页关联人工稿。',
      provenance: 'manual',
      review: 'needs-review',
      sources: [{ ...version, pageIndex: 1, geometry }],
    });
    for (let index = 0; index < 24; index++)
      draft.content.blocks.push({
        id: `manual-${index}`,
        kind: 'paragraph',
        text:
          `人工段落 ${index} ` + '用于校对返回现场和独立滚动恢复。'.repeat(6),
        provenance: 'manual',
        review: 'reviewed',
        sources: [],
      });
  }
  if (malformed) {
    const bytes = new Blob(['This is a damaged PDF'], {
        type: 'application/pdf',
      }),
      byteVersion = await hashBytes(bytes);
    resources.push({
      id: 'original-malformed',
      role: 'original',
      bytes,
      byteVersion,
      mediaType: 'application/pdf',
    });
    for (const draft of [doc.structured!.saved!, doc.structured!.working!]) {
      draft.sources.push({
        sourceId: 'source-malformed',
        byteVersion,
        byteLength: bytes.size,
        resourceId: 'original-malformed',
      });
      draft.resourceIds.push('original-malformed');
    }
  }
  snapshot.workspace = emptyWorkspace();
  snapshot.imported.push({
    id: 'old',
    name: '旧资料.md',
    content: '# 旧资料\n原稿保持',
    origin: '本地导入',
    addedAt: 2,
  });
  return { snapshot, resources };
}
