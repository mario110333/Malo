import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../lib/save-recovery.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { saveRecovery, saveNeedsVerification, saveFailureMessage, saveIntentFor, saveRetryAllowed, resourceRootMatches, resourceRootRestriction, resourceSaveError } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

test('retry permission follows the actual picker, including a forced Save As without a trusted version', () => {
  const doc = { filePath: 'D:/one.md', origin: '本地导入', fileVersion: 'v1' };
  const denied = { errorCode: 'access-denied', outputOutcome: 'not-committed' };
  for (const intent of [saveIntentFor(doc, true), saveIntentFor({ ...doc, fileVersion: undefined }, false), saveIntentFor({ ...doc, origin: '内置' }, false)]) {
    assert.equal(intent, 'as');
    assert.equal(saveRetryAllowed({ ...denied, intent }), false);
    assert.equal(saveRetryAllowed({ intent, errorStage: 'prepare' }), false);
  }
  assert.equal(saveIntentFor({}, false), 'create');
  const intent = saveIntentFor(doc, false);
  assert.equal(intent, 'write');
  assert.equal(saveRetryAllowed({ ...denied, intent }), true);
  assert.equal(saveRetryAllowed({ ...denied, intent, hasSaveReceipt: true }), false);
});

test('a missing write outcome takes precedence over advice for a rejected destination', () => {
  for (const code of ['encoding-error','encoding-required']) {
    assert.match(saveFailureMessage(code, 'not-committed'), /编码.*未写入.*隐藏字符.*草稿/);
    assert.match(saveFailureMessage(code, 'unknown'), /尚未确认/);
  }
  assert.match(saveFailureMessage('target-open', 'unknown'), /尚未确认/);
  assert.match(saveFailureMessage('target-open', 'not-committed'), /另一篇文档/);
  assert.match(saveFailureMessage('association-resources-unverified', 'not-committed', 'history'), /撤销记录/);
});

test('the restriction reported after a picker round trip follows the original resource guards', () => {
  const image = { plainText: false, firstFile: false, retainsEditor: false, hasLocalImages: true, hasAssetSource: false };
  const blocked = 'association-resources-unverified';
  assert.match(resourceSaveError(blocked, resourceRootRestriction(image)), /关联原文件.*原文件夹/);
  assert.match(resourceSaveError(blocked), /关联不一致/);
  assert.equal(resourceRootMatches('D:\\one.md', 'd:/'), true);
  assert.equal(resourceRootMatches('D:/docs/one.md', 'D:/other'), false);
  assert.equal(resourceRootMatches(undefined, 'D:/docs'), false);
  const verified = { ...image, hasAssetSource: true };
  assert.equal(resourceRootRestriction(verified), undefined);
  assert.match(resourceSaveError(blocked, resourceRootRestriction({ ...verified, retainsEditor: true })), /撤销记录.*原文件夹/);
  const retained = { ...image, hasLocalImages: false, retainsEditor: true };
  assert.equal(resourceRootRestriction(retained), 'history', 'an undo can still bring back an image');
  assert.equal(resourceRootRestriction({ ...retained, plainText: true }), undefined);
  assert.equal(resourceRootRestriction({ ...retained, firstFile: true }), undefined);
  assert.equal(resourceRootRestriction({ ...retained, retainsEditor: false }), undefined);
});

test('asset failures distinguish source, target, and uncollected copies without inviting a second unknown write', () => {
  for (const [errorCode, wording] of [
    ['asset-conflict', /同名.*空文件夹/], ['asset-source-unavailable', /图片来源/], ['asset-missing', /恢复图片/],
    ['asset-rollback-failed', /未能回收/], ['image-too-large', /过大/], ['asset-path', /路径/],
    ['asset-source-changed', /已变化/], ['asset-target-exists', /新文件名/],
  ]) {
    assert.match(resourceSaveError(errorCode), wording);
    assert.equal(saveRecovery({ errorCode }).action, 'resource-location');
    assert.equal(saveRecovery({ errorCode, outputOutcome: 'unknown', hasSaveReceipt: true }).action, 'query-save');
  }
  assert.equal(resourceSaveError('not-opened'), undefined);
});

test('save failures offer the action supported by the actual cause and returned target', () => {
  assert.deepEqual(saveRecovery({ errorCode: 'not-opened' }), { action: 'relink' });
  assert.deepEqual(saveRecovery({ errorCode: 'target-open', errorTargetPath: 'D:/two.md' }), { action: 'occupied-document', path: 'D:/two.md' });
  assert.equal(saveRecovery({ errorCode: 'target-open' }), null, 'never guess which document owns an unreported picker target');
  assert.deepEqual(saveRecovery({ errorCode: 'asset-conflict' }), { action: 'resource-location' });
  assert.deepEqual(saveRecovery({ errorCode: 'conflict-recovery', recoveryPath: 'D:/retained-copy.md' }), { action: 'recover-copy', path: 'D:/retained-copy.md' });
});

test('unknown or committed outcomes require verification instead of another write', () => {
  for (const details of [{ errorCode: 'io-error', outputOutcome: 'unknown' }, { errorCode: 'association-unconfirmed', errorStage: 'receipt' }, { errorCode: 'source-unconfirmed' }]) {
    assert.deepEqual(saveRecovery(details), { action: 'backup-library' });
    assert.equal(saveNeedsVerification(details), true);
  }
  assert.deepEqual(saveRecovery({ errorCode: 'association-unconfirmed', errorStage: 'association', outputOutcome: 'committed-unverified' }), { action: 'check-file' });
  assert.equal(saveNeedsVerification({ errorCode: 'conflict-recovery' }), true);
  assert.equal(saveNeedsVerification({ errorCode: 'access-denied', outputOutcome: 'not-committed' }), false);
  assert.equal(saveRecovery({ errorCode: 'access-denied' }), null);
});

test('a document blocked before its own write can explicitly retry the source guard after another writer is recovered', () => {
  const blocked = { errorCode: 'source-unconfirmed', errorStage: 'prepare' };
  assert.equal(saveNeedsVerification(blocked), false);
  assert.equal(saveRecovery(blocked), null);
  assert.equal(saveNeedsVerification({ ...blocked, hasSaveReceipt: true }), true);
  assert.equal(saveNeedsVerification({ ...blocked, outputOutcome: 'unknown' }), true);
  assert.deepEqual(saveRecovery({ errorCode: 'association-unconfirmed', errorStage: 'settle', hasSaveReceipt: true }), { action: 'backup-library' });
});
