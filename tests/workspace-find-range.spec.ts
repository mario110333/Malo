import { test, expect } from '@playwright/test';
import { findInRange, parseFindRange } from '../lib/workspace-find-range';
import { uncoveredBody } from '../lib/original-page-coverage';
import type { RecognitionPage } from '../lib/document-intelligence';
import type { EpubReadingBook } from '../lib/epub-reading';
import type { OriginalSource } from '../lib/original-source';

test('mixed PDF reports digital, margin-only, unavailable scan and failed pages independently', async () => {
  const source = { sourceId: 'mixed', byteLength: 902, byteVersion: 'a'.repeat(64) };
  const geometry = { width: 600, height: 800, rotation: 0, unit: 'pdf-pt', origin: 'bottom-left' } as const;
  const reads: number[] = [];
  const original = {
    source, pageCount: 5, name: '混合.pdf', diagnostics: () => [],
    async extractTextPage(pageIndex: number): Promise<RecognitionPage | null> {
      reads.push(pageIndex);
      if (pageIndex === 2) return null;
      if (pageIndex === 3) throw new Error('page-unavailable');
      const y = pageIndex === 1 ? 765 : 351;
      return {
        schema: 1, id: 'p-' + pageIndex, materialId: 'doc', source, pageIndex, geometry,
        method: 'digital-text', state: 'complete', rawText: '预算120元', diagnostics: [],
        engine: { id: 'pdf', version: '1', modelVersion: 'text' }, optionsVersion: 'proof',
        blocks: [{ id: 'b', kind: 'text', confidence: 1, range: { start: 0, length: 6, unit: 'utf16' },
          location: { ...source, pageIndex, geometry, polygon: [
            { x: 100, y }, { x: 210, y }, { x: 210, y: y + 20 }, { x: 100, y: y + 20 },
          ] } }],
      };
    },
  } as unknown as OriginalSource;
  const search = (input: OriginalSource) => findInRange({ original: input, materialId: 'doc' },
    '1-4', '120', new AbortController().signal, () => {});
  const result = await search(original);
  expect(result.units.map(unit => unit.status)).toEqual(['searched', 'partial', 'empty', 'failed']);
  expect(result.hits.map(hit => [hit.location?.pageIndex, hit.quote])).toEqual([[0, '120'], [1, '120']]);
  const denied = await search({ ...original, textCopyAllowed: false });
  expect(denied.hits).toEqual([]);
  expect(denied.units.every(unit => unit.status === 'failed')).toBe(true);
  expect(reads).toEqual([0, 1, 2, 3]);
});

test('range limits and cancellation keep exact coverage, release the independent reader and never open a visible chapter', async () => {
  expect(parseFindRange('3，1-3,5', 6)).toEqual([0, 1, 2, 4]);
  expect(parseFindRange('1-1025', 1025)).toBeNull();
  expect(parseFindRange('1,0', 2)).toBeNull();
  const reads: number[] = [];
  let disposed = 0;
  const book = {
    source: { sourceId: 'book', byteLength: 13, byteVersion: 'a'.repeat(64) },
    chapters: Array.from({ length: 5 }, (_, i) => ({ path: 'chapter-' + i })),
    async openTextReader() {
      return {
        async read(i: number) {
          reads.push(i);
          if (i === 3) throw new Error('epub-reading-chapter-budget');
          return i === 4 ? 'a'.repeat(201) : '目录😀needle';
        },
        dispose() { disposed++; },
      };
    },
  } as unknown as EpubReadingBook;
  const controller = new AbortController();
  const partial = await findInRange({ book }, '1,3-5', 'needle', controller.signal, n => { if (n === 2) controller.abort(); });
  expect(partial.stop).toBe('cancelled');
  expect(partial.hits).toMatchObject([{ chapterId: 'chapter-0', from: 4 }, { chapterId: 'chapter-2', from: 4 }]);
  expect(partial.units.map(unit => unit.index)).toEqual([0, 2]);
  expect(reads).toEqual([0, 2]);
  const limited = await findInRange({ book }, '4-5', 'a', new AbortController().signal, () => {});
  expect(limited.stop).toBe('limit');
  expect(limited.units).toEqual([{ index: 3, status: 'limit' }]);
  expect(limited.hits).toHaveLength(200);
  expect(disposed).toBe(2);
});

test('digital margins use crop-relative geometry through quarter turns and never flag body, blank or regional OCR', () => {
  const page = {
    method: 'digital-text', state: 'complete', rawText: 'Page 1',
    geometry: { width: 600, height: 380, rotation: 90, unit: 'pdf-pt', origin: 'bottom-left' },
    blocks: [{ location: { polygon: [{ x: 35, y: 334 }, { x: 85, y: 334 }, { x: 85, y: 350 }, { x: 35, y: 350 }] } }],
  } as RecognitionPage;
  expect(uncoveredBody(page)).toEqual({ x: 0, y: 0, width: 600, height: 330.2 });
  expect(uncoveredBody({ ...page, state: 'blank', rawText: '' })).toBeNull();
  expect(uncoveredBody({ ...page, method: 'ocr' })).toBeNull();
  expect(uncoveredBody({ ...page, region: { x: 0, y: 0, width: 600, height: 300 } })).toBeNull();
  page.blocks[0].location.polygon!.forEach(point => { point.x += 200; point.y -= 145; });
  expect(uncoveredBody(page)).toBeNull();
});
