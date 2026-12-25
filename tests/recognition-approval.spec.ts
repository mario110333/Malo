import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
const urls = Object.fromEntries(
  [
    'lib/recognition-comparison.ts',
    'lib/recognition-region-selection.ts',
    'lib/structured-editor-session.ts',
    'lib/structured-visual.ts',
    'tests/support/structured-draft-fixture.ts',
    'lib/original-source.ts',
  ].map((path) => [path, '/@fs/' + resolve(path).replace(/\\/g, '/')]),
);
test.beforeEach(async ({ page }) => {
  await page.route('**/__approval__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="editor"></div>',
    }),
  );
  await page.goto('/__approval__');
});
test('candidate approvals reject stale, composing and locked targets; repeated insert IDs and nested table replacement undo preserve manual structure', async ({
  page,
}) => {
  const result = await page.evaluate(async (urls) => {
    const sessionModule = (await import(
      /* @vite-ignore */ urls['lib/structured-editor-session.ts']
    )) as typeof import('../lib/structured-editor-session');
    const fixture = (await import(
      /* @vite-ignore */ urls['tests/support/structured-draft-fixture.ts']
    )) as typeof import('./support/structured-draft-fixture');
    const visual = (await import(
      /* @vite-ignore */ urls['lib/structured-visual.ts']
    )) as typeof import('../lib/structured-visual');
    const original = fixture.structuredSample('a'.repeat(64), 123).content,
      session = sessionModule.createStructuredEditorSession(original);
    let locked = false;
    const api = sessionModule.attachStructuredEditor(
      document.querySelector('#editor')!,
      session,
      {
        scope: 'approval-1',
        editing: () => true,
        locked: () => locked,
        t: (key) => key,
        onChange: () => {},
        onSelectBlock: () => {},
        onFeedback: () => {},
        onChapterDelivery: () => {},
      },
    );
    try {
      const candidate = {
        ...original.blocks[0],
        provenance: 'recognition' as const,
        review: 'unreviewed' as const,
      };
      const target = api.captureRecognition(original.blocks[0].id)!;
      locked = true;
      const lock = api.applyRecognition(target, candidate, 'replace');
      locked = false;
      api.view.dom.dispatchEvent(new CompositionEvent('compositionstart'));
      const composition = api.applyRecognition(target, candidate, 'replace');
      api.view.dom.dispatchEvent(new CompositionEvent('compositionend'));
      const before = structuredClone(session.content);
      api.view.dispatch(
        api.view.state.tr.setSelection(api.view.state.selection),
      );
      const stale = api.applyRecognition(target, candidate, 'replace');
      const first = api.applyRecognition(
          api.captureRecognition(original.blocks[0].id)!,
          candidate,
          'insert',
        ),
        second = api.applyRecognition(
          api.captureRecognition(original.blocks[0].id)!,
          candidate,
          'insert',
        );
      const ids = session.content.blocks.map((block) => block.id);
      api.undo();
      api.undo();
      const undone = structuredClone(session.content);
      const table = original.blocks.find((block) => block.kind === 'table')!,
        tableTarget = api.captureRecognition(table.id)!,
        flatten = api.applyRecognition(tableTarget, candidate, 'replace');
      const changed = structuredClone(table);
      if (changed.kind === 'table') {
        const child = changed.cells[0].blocks[0];
        if ('text' in child) child.text = '候选表格文字';
      }
      const replaced = api.applyRecognition(
          api.captureRecognition(table.id)!,
          changed,
          'replace',
        ),
        after = structuredClone(session.content);
      api.undo();
      const restored = structuredClone(session.content);
      return {
        lock,
        composition,
        stale,
        before,
        first,
        second,
        ids,
        undone,
        flatten,
        replaced,
        after,
        restored,
        original,
        valid: visual.visualToStructured(api.view.state.doc),
      };
    } finally {
      api.destroy();
    }
  }, urls);
  expect(result.lock).toBe(false);
  expect(result.composition).toBe(false);
  expect(result.stale).toBe(false);
  expect(result.before).toEqual(result.original);
  expect(result.first).toBe(true);
  expect(result.second).toBe(true);
  expect(new Set(result.ids).size).toBe(result.ids.length);
  expect(result.undone).toEqual(result.original);
  expect(result.flatten).toBe(false);
  expect(result.replaced).toBe(true);
  expect(
    result.after.blocks.filter((block) => block.kind === 'table')[0],
  ).not.toEqual(
    result.original.blocks.filter((block) => block.kind === 'table')[0],
  );
  expect(result.restored).toEqual(result.original);
  expect(result.valid).toEqual(result.original);
});
test('visible region coordinates use PDF origin and each actual raster rotation; invalid and overflowing fields are rejected', async ({
  page,
}) => {
  const result = await page.evaluate(async (urls) => {
    const { recognitionRegionFromViewport } = (await import(
      /* @vite-ignore */ urls['lib/recognition-region-selection.ts']
    )) as typeof import('../lib/recognition-region-selection');
    const transforms = [
      [1, 0, 0, -1, 0, 300],
      [0, 1, 1, 0, 0, 0],
      [-1, 0, 0, 1, 200, 0],
      [0, -1, -1, 0, 200, 300],
    ] as const;
    const rect = { left: 25, top: 10, width: 50, height: 20 };
    const regions = transforms.map((imageToSource, index) =>
      recognitionRegionFromViewport(
        {
          pageIndex: 0,
          blob: new Blob(),
          width: index % 2 ? 300 : 200,
          height: index % 2 ? 200 : 300,
          geometry: {
            width: 200,
            height: 300,
            unit: 'pdf-pt',
            origin: 'bottom-left',
            rotation: ([0, 90, 180, 270] as const)[index],
          },
          imageToSource: [...imageToSource],
        },
        rect,
      ),
    );
    const raster = {
      pageIndex: 0,
      blob: new Blob(),
      width: 200,
      height: 300,
      geometry: {
        width: 200,
        height: 300,
        unit: 'image-px' as const,
        origin: 'top-left' as const,
        rotation: 0 as const,
      },
      imageToSource: [1, 0, 0, 1, 0, 0] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ],
    };
    const invalid = [
      { ...rect, width: 0 },
      { ...rect, left: -1 },
      { ...rect, width: 100 },
      { ...rect, height: NaN },
    ].map((value) => {
      try {
        recognitionRegionFromViewport(raster, value);
        return '';
      } catch (error) {
        return (error as Error).message;
      }
    });
    return {
      regions,
      invalid,
      image: recognitionRegionFromViewport(raster, rect),
    };
  }, urls);
  expect(result.regions).toEqual([
    { x: 50, y: 210, width: 100, height: 60 },
    { x: 20, y: 75, width: 40, height: 150 },
    { x: 50, y: 30, width: 100, height: 60 },
    { x: 140, y: 75, width: 40, height: 150 },
  ]);
  expect(result.image).toEqual({ x: 50, y: 30, width: 100, height: 60 });
  expect(result.invalid).toEqual(
    Array(4).fill('invalid-original-recognition-region'),
  );
});
