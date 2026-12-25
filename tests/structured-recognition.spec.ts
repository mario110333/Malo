import path from 'node:path';
import { test, expect } from '@playwright/test';

const files = ['lib/document-intelligence.ts', 'lib/recognition-task-store.ts', 'lib/recognition-task-runner.ts',
  'lib/structured-draft-store.ts', 'tests/support/structured-recognition-fixture.ts'].map(file => '/@fs/' + path.resolve(file).replace(/\\/g, '/'));
const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

test('structured task checkpoints reopen and become editable drafts with exact source bytes; malformed reruns never replace saved or recovery edits', async ({ page }) => {
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/main.tsx*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  const initial = await page.evaluate(async ({ files, imageBase64 }) => {
    const intelligence = await import(/* @vite-ignore */ files[0]) as typeof import('../lib/document-intelligence');
    const tasks = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/recognition-task-store');
    const runner = await import(/* @vite-ignore */ files[2]) as typeof import('../lib/recognition-task-runner');
    const drafts = await import(/* @vite-ignore */ files[3]) as typeof import('../lib/structured-draft-store');
    const fixture = await import(/* @vite-ignore */ files[4]) as typeof import('./support/structured-recognition-fixture');
    const bytes = new Blob([Uint8Array.from(atob(imageBase64), char => char.charCodeAt(0))]);
    const byteVersion = await drafts.hashBytes(bytes);
    const first = fixture.structuredRecognition(byteVersion, bytes.size);
    const spec: import('../lib/recognition-task-store').RecognitionTaskSpec = { materialId: first.materialId, source: first.source,
      pageCount: 2, selectedPages: [1, 0], optionsVersion: first.optionsVersion, engines: { ocr: first.engine } };
    const store = await tasks.openRecognitionTaskStore('malo-recognition-sample-structured-bridge');
    await store.create('good', spec, 1); let closes = 0;
    const completed = await runner.runRecognitionTask({ store, taskId: 'good', source: spec.source, backend: {
      async processPage(request) {
        const result = fixture.structuredRecognition(byteVersion, bytes.size, request.pageIndex); result.id = request.resultId; return result;
      }, async close() { closes++; },
    } });
    const pages = await Promise.all(completed.pages.map(item => store.result('good', item.pageIndex)));
    const content = intelligence.draftFromRecognition(pages.filter((item): item is import('../lib/document-intelligence').RecognitionPage => !!item),
      { requiredStructures: ['table', 'formula'] });
    const draft = await drafts.openStructuredDraftStore('malo-structured-sample-structured-bridge');
    const snapshot: import('../lib/structured-draft-store').DraftSnapshot = { content,
      sources: [{ ...spec.source, resourceId: 'original-image' }], resourceIds: ['original-image', 'owned-image'] };
    const resources: import('../lib/structured-draft-store').DraftResource[] = [
      { id: 'original-image', role: 'original', mediaType: 'image/png', byteVersion, bytes },
      { id: 'owned-image', role: 'owned', mediaType: 'image/png', byteVersion, bytes },
    ];
    const created = await draft.putWorking('draft', spec.materialId, 0, snapshot, resources, 2);
    const saved = await draft.commit('draft', created.revision, 3);
    const edited = structuredClone(snapshot);
    const table = edited.content.blocks[1]; if (table.kind !== 'table') throw new Error('fixture-table');
    const paragraph = table.cells[2].blocks[0]; const formula = table.cells[3].blocks[0];
    if (paragraph.kind !== 'paragraph' || formula.kind !== 'formula') throw new Error('fixture-block');
    paragraph.text = '人工校订稿 😀'; paragraph.review = 'needs-review'; formula.latex = '\\frac{9}{b}+x^2';
    await draft.putWorking('draft', spec.materialId, saved.revision, edited, [], 4);
    const before = await draft.exportBackup(); draft.close(); store.close();
    return { completed, spec, closes, before, content, byteVersion };
  }, { files, imageBase64 });
  expect(initial.completed.state).toBe('completed'); expect(initial.closes).toBe(1);
  await page.reload();
  const reopened = await page.evaluate(async ({ files, spec, byteVersion }) => {
    const tasks = await import(/* @vite-ignore */ files[1]) as typeof import('../lib/recognition-task-store');
    const runner = await import(/* @vite-ignore */ files[2]) as typeof import('../lib/recognition-task-runner');
    const drafts = await import(/* @vite-ignore */ files[3]) as typeof import('../lib/structured-draft-store');
    const fixture = await import(/* @vite-ignore */ files[4]) as typeof import('./support/structured-recognition-fixture');
    const store = await tasks.openRecognitionTaskStore('malo-recognition-sample-structured-bridge');
    const draft = await drafts.openStructuredDraftStore('malo-structured-sample-structured-bridge');
    const durable = await Promise.all([store.result('good', 0), store.result('good', 1)]);
    const changed = { ...spec, optionsVersion: 'malformed-candidate-contract-v1' };
    await store.create('bad', changed, 5);
    const bad = await runner.runRecognitionTask({ store, taskId: 'bad', source: spec.source, backend: {
      async processPage(request) {
        const result = fixture.structuredRecognition(byteVersion, spec.source.byteLength, request.pageIndex);
        result.id = request.resultId; result.optionsVersion = changed.optionsVersion;
        const table = result.blocks[1].structure!; if (table.kind !== 'table') throw new Error('fixture-table');
        table.cells[3].blocks[0].sources[0].byteVersion = 'b'.repeat(64); return result;
      }, async close() {},
    } });
    const absent = await store.result('bad', 0); const after = await draft.exportBackup();
    const record = await draft.get('draft');
    const target = await drafts.openStructuredDraftStore('malo-structured-sample-structured-bridge-restored');
    await target.restoreBackup(after); const restored = await target.exportBackup();
    target.close(); draft.close(); store.close(); return { durable, bad, absent, after, record, restored };
  }, { files, spec: initial.spec, byteVersion: initial.byteVersion });
  expect(reopened.durable.map(item => item!.blocks[1].structure!.kind)).toEqual(['table', 'table']);
  expect(reopened.bad.state).toBe('partial'); expect(reopened.bad.pages.map(item => item.errorCode)).toEqual(['recognition-structure-source-mismatch', 'recognition-structure-source-mismatch']);
  expect(reopened.absent).toBeUndefined(); expect(reopened.after).toEqual(initial.before); expect(reopened.restored).toEqual(initial.before);
  expect(reopened.record!.saved!.content).toEqual(initial.content);
  expect(reopened.after.resources.every(resource => resource.base64 === imageBase64)).toBe(true);
  const table = reopened.record!.working!.content.blocks[1]; if (table.kind !== 'table') throw new Error('fixture-table');
  expect(table.cells[2].blocks[0]).toMatchObject({ kind: 'paragraph', text: '人工校订稿 😀', review: 'needs-review' });
  expect(table.cells[3].blocks[0]).toMatchObject({ kind: 'formula', latex: '\\frac{9}{b}+x^2' });
});
