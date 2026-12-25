import assert from 'node:assert/strict';
import { test } from 'node:test';
import { libraryModule } from './support/library-modules.mjs';

const { validateSnapshot } = await libraryModule('reader-storage');
const manuscript = { id: 'a', name: '原稿.md', content: '原文', draft: '工作稿', addedAt: 1, origin: '本地导入' };
const anchor = { block: 0, textIndex: 2, offset: 10, y: -5, quote: '原文' };
const position = { scrollTop: 10, percent: 25, updatedAt: 1, anchor };
const comparison = { left: 'a', right: 'b', focus: 'right', ratio: 20, sync: true, positions: { a: position } };
const mark = { id: 'mark', documentId: 'a', heading: '首章', note: '', scrollTop: 5, percent: 20, createdAt: 2 };
const quote = { quote: '原文', prefix: '', suffix: '', fingerprint: 'h', start: 0, occurrences: 1 };
const comment = { id: 'c', documentId: 'a', anchor: quote, note: '校对', createdAt: 1, color: 'yellow' };
const pending = { documentId: 'a', annotationId: 'draft', reply: '', edit: null, anchor: quote };

function rejected(value, message) {
  const before = structuredClone(value);
  assert.throws(() => validateSnapshot(value), { message });
  assert.deepEqual(value, before);
}

void test('legacy and restored snapshots preserve order, drafts, missing targets and metadata', () => {
  assert.deepEqual(validateSnapshot({}), { imported: [] });
  assert.deepEqual(validateSnapshot({ imported: null, tabSession: null }), { imported: [], tabSession: null });
  const saved = {
    imported: [{ ...manuscript, id: 'z', origin: '内置' }, manuscript],
    schemaVersion: 2, revision: 7, documentOrder: ['z', 'a'], activeId: 'missing',
    settings: { locale: 'zh-CN' }, panels: { left: true, context: 'toc' },
    marks: [mark], positions: { a: position },
    tabSession: { left: { tabs: [{ id: 'missing', zoom: 50 }], current: 0 }, right: { tabs: [], current: -1 } },
  };
  const before = structuredClone(saved);
  const result = validateSnapshot(saved);
  assert.deepEqual(result, before);
  assert.strictEqual(result.imported, saved.imported);
  assert.strictEqual(result.positions, saved.positions);
  rejected({ ...saved, panels: { context: 'other' } }, 'invalid-panel-context');
  rejected({ ...saved, tabSession: { left: { tabs: [], current: 0 } } }, 'invalid-tab-session');
});

void test('the first invalid field keeps its original error before any migration can proceed', () => {
  const output = { kind: 'html', paper: 'A4', margin: 18, pageNumbers: true, headerFooter: false, landscape: false };
  assert.deepEqual(validateSnapshot({ lastSuccessfulOutput: output }).lastSuccessfulOutput, output);
  rejected(null, 'invalid-library');
  rejected({ lastSuccessfulOutput: { ...output, annotationIds: ['c'] }, imported: {} }, 'invalid-successful-output-parameters');
  rejected({ imported: {}, workspace: false }, 'invalid-documents');
  rejected({ imported: [manuscript, manuscript], activeId: 1 }, 'invalid-document');
  rejected({ workspace: {}, activeId: 1 }, 'invalid-workspace');
  rejected({ activeId: 1, settings: null }, 'invalid-active');
  rejected({ settings: null, positions: [] }, 'invalid-settings');
});

void test('document validation retains independent history, association, save and portable source checks', () => {
  const source = { schema: 1, documentId: 'source', filePath: 'D:/book.md' };
  const imported = [{ ...manuscript, portableSource: source, plainHistory: { schema: 1, entries: [] } }];
  assert.deepEqual(validateSnapshot({ imported }), { imported });
  for (const [bad, error] of [
    [{ recognition: {} }, 'recognition-without-structured-draft'],
    [{ plainHistory: { schema: 1, entries: null } }, 'invalid-plain-history'],
    [{ association: { schema: 1, generation: '' } }, 'invalid-document-association'],
    [{ pendingSave: {} }, 'invalid-pending-save'],
    [{ portableSource: { ...source, draft: 'extra' } }, 'invalid-portable-source'],
    [{ documentDate: '2023-02-29' }, 'invalid-document-date'],
  ]) rejected({ imported: [{ ...manuscript, ...bad }] }, error);
  const workspace = { sort: 'import', folders: [], roots: [], expanded: [] };
  rejected({ workspace, imported: [{ ...manuscript, folderId: 'missing' }] }, 'missing-document-folder');
});

void test('document origin and focused side reject arrays that stringify to valid labels', () => {
  rejected({ imported: [{ ...manuscript, origin: ['本地导入'] }] }, 'invalid-document');
  rejected({ comparison: { ...comparison, focus: ['right'] } }, 'invalid-comparison');
});

void test('single, comparison and paired positions agree on anchors while preserving bookmark errors', () => {
  const paired = { id: 'a', positions: { left: position, right: position } };
  const both = { ...comparison, paired, zooms: { left: 50, right: 200 } };
  const snapshot = { imported: [], comparison: both, marks: [{ ...mark, sourceLine: 1, anchor }] };
  assert.deepEqual(validateSnapshot(snapshot), snapshot);
  const bad = { ...anchor, quote: 'x'.repeat(33) };
  const positions = { left: { ...position, anchor: bad } };
  for (const input of [{ positions }, { comparison: { ...both, positions } },
    { comparison: { ...both, paired: { ...paired, positions } } }]) {
    rejected(input, 'invalid-position-anchor');
  }
  rejected({ comparison: { ...both, paired: { id: 'a', positions: { a: position } } } }, 'invalid-paired-position');
  rejected({ comparison: { ...both, zooms: { right: 201 }, positions } }, 'invalid-comparison-zoom');
  rejected({ marks: [{ ...mark, anchor: bad, sourceLine: 0 }] }, 'invalid-mark-anchor');
  rejected({ marks: [{ ...mark, sourceLine: 0 }] }, 'invalid-mark-source-line');
});

void test('saved annotations and pending replies retain distinct identity and anchor rules', () => {
  const longContext = { ...quote, prefix: 'a'.repeat(65) };
  const saved = { ...comment, replies: [{ id: 'r', text: '收到', createdAt: 1 }] };
  const snapshot = { imported: [], annotations: [saved], unsubmittedAnnotations: [{ ...pending, anchor: longContext }] };
  assert.deepEqual(validateSnapshot(snapshot), snapshot);
  rejected({ annotations: [saved, saved] }, 'invalid-annotation');
  rejected({ annotations: [{ ...saved, replies: [{ id: 'r' }] }] }, 'invalid-annotation-replies');
  rejected({ annotations: [{ ...saved, anchor: longContext }] }, 'invalid-annotation-anchor');
  rejected({ unsubmittedAnnotations: [pending, pending] }, 'invalid-unsubmitted-annotations');
  rejected({ unsubmittedAnnotations: [{ ...pending, edit: '修改' }] }, 'invalid-unsubmitted-annotations');
});
