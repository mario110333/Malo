import { test, expect } from '@playwright/test';
import { resolveOriginalOutline } from '../lib/original-outline';
import { originalPageWidth } from '../lib/original-reading-layout';
import type { OriginalRasterPage } from '../lib/original-source';

test('PDF outline follows resolved destinations and preserves unmapped entries rather than guessing pages', async () => {
  const result = await resolveOriginalOutline(
    [
      { title: '第二页', dest: 'named', items: [{ title: '子节', dest: [0] }] },
      { title: '外链', url: 'https://example.com' },
      { title: '失效', dest: [7] },
    ],
    3,
    async (destination) =>
      destination === 'named'
        ? 1
        : Array.isArray(destination)
          ? destination[0]
          : null,
  );
  expect(result).toEqual({
    entries: [
      { title: '第二页', pageIndex: 1, level: 0 },
      { title: '子节', pageIndex: 0, level: 1 },
      { title: '外链', pageIndex: null, level: 0 },
      { title: '失效', pageIndex: null, level: 0 },
    ],
    truncated: false,
  });
});

test('outline bounds traversal, labels and late aborted destinations', async () => {
  const full = await resolveOriginalOutline(
    Array.from({ length: 1010 }, () => ({ title: 'x'.repeat(2000) })),
    1,
    async () => 0,
  );
  expect(full.entries).toHaveLength(1000);
  expect(full.entries[0].title).toHaveLength(1000);
  expect(full.truncated).toBe(true);
  const controller = new AbortController();
  await expect(
    resolveOriginalOutline(
      [{ title: '迟到', dest: 'late' }],
      1,
      async () => {
        controller.abort();
        return 0;
      },
      controller.signal,
    ),
  ).rejects.toThrow();
});

test('fit page considers both pane dimensions and fixed zoom respects rotated PDF points', () => {
  const raster: OriginalRasterPage = {
    blob: new Blob(),
    width: 800,
    height: 600,
    pageIndex: 0,
    geometry: {
      width: 600,
      height: 800,
      unit: 'pdf-pt',
      origin: 'bottom-left',
      rotation: 90,
    },
    imageToSource: [1, 0, 0, 1, 0, 0],
  };
  expect(
    originalPageWidth(raster, 'width', { width: 300, height: 150 }),
  ).toBeUndefined();
  expect(originalPageWidth(raster, 'page', { width: 300, height: 150 })).toBe(
    200,
  );
  expect(
    originalPageWidth(raster, 100, { width: 300, height: 150 }),
  ).toBeCloseTo((800 * 4) / 3);
  expect(
    originalPageWidth(raster, 200, { width: 300, height: 150 }),
  ).toBeCloseTo((1600 * 4) / 3);
  expect(
    originalPageWidth(raster, 301, { width: 300, height: 150 }),
  ).toBeUndefined();
});
