import { expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import type { NativeDocument, NativeSaveReceipt } from '../../lib/native-file-contract';
import type { ReaderDocument } from '../../lib/documents';
import { installNativeSourceMock, type NativeSourceMock } from './native-source-mock';

export type SaveMode = 'normal' | 'lost-reply' | 'lost-denied' | 'lost-cancel' | 'silent-success' | 'pending-choice' | 'pending-check' | 'terminal-unknown' | 'reconcile-failure' | 'settle-unknown' | 'association-failure' | 'close-cancel' | 'close-denied' | 'colliding-save-as' | 'cross-format' | 'detached-copy' | 'associated-copy' | 'restart-picker' | 'restart-unknown' | 'restart-saved';
export type SaveUiState = {
  submitted?: string;
  beforeReply?: (path: string, content: string) => Promise<void>;
  beforeRestartReply?: () => Promise<void>;
  restartTokens?: string[];
  exportMarkdown?: (content: string) => Promise<string>;
  mode: SaveMode; writes: number; approvals: number; adoptions: number; failed: boolean; failPendingBarrier: boolean;
  receipt: NativeSaveReceipt | null; requests: { channel: string; operation: string; token?: string; ownerId?: string; occupiedPaths?: string[]; path?:string; expectedVersion?:string; readOnlyAssetSource?:string; imagePaths?:string[]; allowRootChange?:boolean }[];
  close(): void;
};
export type SaveUiWindow = Window & { saveRecoveryNative: SaveUiState };

/** Real application and IDB; native/source transport is a deterministic model. */
export async function installSaveRecoveryNative(page: Page, mode: SaveMode) {
  await installNativeSourceMock(page);
  await page.addInitScript(mode => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const documents = new Map<string, NativeDocument>();
    let mock: NativeSourceMock | undefined;
    let throwAssociation = false;
    let originalSettleId = '';
    const state: SaveUiState = { mode, writes: 0, approvals: 0, adoptions: 0, failed: false, failPendingBarrier: false, receipt: null, requests: [], close: () => emit({ type: 'close-request' }) };
    const emit = (data: unknown) => {
      const reply = data as { type?: string; requestId?: string; operation?: string; ok?: boolean; result?: object };
      if (reply.type === 'source-result' && reply.operation === 'settle' && reply.requestId === originalSettleId && reply.ok) {
        if (state.mode === 'settle-unknown' && !state.failed) {
          state.failed = true; data = { ...reply, result: { ...reply.result, malformed: true } };
        } else if (state.mode === 'association-failure' && !state.failed) throwAssociation = true;
      }
      queueMicrotask(() => listeners.forEach(listener => listener({ data } as MessageEvent)));
    };
    const uuid = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => {
      if (throwAssociation) { throwAssociation = false; state.failed = true; throw new Error('injected-association-failure'); }
      return uuid();
    };
    const source = () => mock ??= window.createNativeSourceMock({ emit, resolveDocument: request => documents.get(request.path ?? '') ?? null });
    // Inject a real transaction abort only while publishing a PendingSave row.
    // oxlint-disable-next-line typescript/unbound-method -- Apply to the actual IDB store below; never call without its receiver.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (state.failPendingBarrier && this.transaction.db.name === 'moonreader-library' && this.name === 'documents' && (args[0] as ReaderDocument)?.pendingSave)
        this.transaction.abort();
      return request;
    };
    const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');
    const webview = {
      addEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_name: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage(message: string) {
        if (message === 'close-approved') { state.approvals++; return; }
        if (message.startsWith('source:')) {
          const request = JSON.parse(message.slice(7)); state.requests.push({ channel: 'source', operation: request.operation, token: request.token, ownerId: request.ownerId });
          if (request.operation === 'settle' && request.decision === 'adopt' && request.token === state.receipt?.source?.token) {
            state.adoptions++; originalSettleId = request.requestId;
          }
          if (request.operation === 'sync' && state.mode === 'reconcile-failure' && state.adoptions && !state.failed) {
            state.failed = true;
            emit({ type: 'source-result', protocol: 1, requestId: request.requestId, operation: request.operation, hostSessionId: source().snapshot().hostSessionId, ok: false, result: null, error: { code: 'source-handoff-conflict' } }); return;
          }
          source().handle(message); return;
        }
        if (!message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5)); state.requests.push({ channel: 'file', operation: request.operation, ownerId: request.source?.ownerId, occupiedPaths: request.occupiedPaths,
          path:request.path, expectedVersion:request.expectedVersion, readOnlyAssetSource:request.readOnlyAssetSource, imagePaths:request.imagePaths, allowRootChange:request.source?.allowRootChange });
        void (async () => {
          let result: unknown;
          if (request.operation === 'save' || request.operation === 'save-as') {
            if (state.mode.startsWith('restart-') && !sessionStorage.getItem('save-interruption')) {
              sessionStorage.setItem('save-interruption',JSON.stringify({id:request.requestId,content:request.content,owner:request.source.ownerId}));
              return;
            }
            state.writes++;
            state.submitted = request.content;
            if ((state.mode === 'lost-denied' || state.mode === 'lost-cancel') && state.writes === 1) {
              state.receipt = {
                originalRequestId: request.requestId, hostSessionId: request.source.hostSessionId,
                frontendEpoch: request.source.frontendEpoch, ownerId: request.source.ownerId,
                state: 'terminal', submittedContentDigest: await digest(request.content), savedContentDigest: null,
                ok: false, code: state.mode === 'lost-cancel' ? 'cancelled' : 'access-denied', result: null, source: null,
                error: null, errorTruncated: false, recoveryPath: null, outputPath: null, outputOutcome: 'not-committed',
              };
              emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { content: 'damaged reply' } });
              return;
            }
            if (request.operation === 'save-as' && (state.mode === 'pending-choice' || state.mode === 'pending-check')) {
              state.receipt = { originalRequestId: request.requestId, hostSessionId: request.source.hostSessionId, frontendEpoch: request.source.frontendEpoch, ownerId: request.source.ownerId,
                state: 'in-flight', selection: state.mode === 'pending-choice' ? 'choosing' : 'checking',
                submittedContentDigest: await digest(request.content), savedContentDigest: null, ok: null, result: null, source: null,
                code: null, error: null, errorTruncated: false, recoveryPath: null, outputPath: null, outputOutcome: null };
              return;
            }
            if (state.mode === 'close-denied' && state.writes === 2) {
              emit({type:'file-result',requestId:request.requestId,ok:false,result:null,error:{code:'access-denied',outputOutcome:'not-committed'}});return;
            }
            if (state.mode === 'close-cancel' && state.writes === 2) {
              emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'cancelled', outputOutcome: 'not-committed' } }); return;
            }
            const path: string = state.mode === 'colliding-save-as'
              ? state.writes <= 2 ? 'D:/occupied.md' : `D:/fresh-${state.writes}.md`
              : state.mode === 'cross-format' && request.operation === 'save-as' ? (/\.txt$/i.test(request.name) ? 'D:/converted.md' : 'D:/converted.txt')
              : state.mode === 'associated-copy' && request.operation === 'save-as' ? 'D:/elsewhere/copy.md'
              : request.path ?? (state.mode === 'detached-copy' ? 'D:/elsewhere/copy.md' : 'D:/one.md');
            if (state.mode === 'associated-copy' && request.operation === 'save-as' && !request.source.allowRootChange) {
              emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'association-resources-unverified', outputPath: path, outputOutcome: 'not-committed' } }); return;
            }
            // Match MoonReader's post-chooser, pre-write target-open guard.
            if (request.operation === 'save-as' && request.occupiedPaths?.includes(path)) {
              emit({ type: 'file-result', requestId: request.requestId, ok: false, result: null, error: { code: 'target-open', outputPath: path, outputOutcome: 'not-committed' } }); return;
            }
            const document: NativeDocument = {
              name: state.mode === 'cross-format' ? path.slice(path.lastIndexOf('/') + 1) : request.name,
              content: request.content, filePath: path, assetRoot: path.slice(0, path.lastIndexOf('/') + 1),
              fileVersion: 'saved-' + state.writes, encoding: 'utf-8', lineEnding: 'lf',
              fileKind: /\.txt$/i.test(path) ? 'text' : 'markdown',
            };
            await state.beforeReply?.(path, request.content);
            documents.set(path, document);
            const saved = source().savedDocument(request, document);
            const { content: _content, ...metadata } = saved;
            const submitted = await digest(request.content);
            state.receipt = { originalRequestId: request.requestId, hostSessionId: request.source.hostSessionId, frontendEpoch: request.source.frontendEpoch, ownerId: request.source.ownerId,
              state: 'terminal', submittedContentDigest: submitted, savedContentDigest: state.mode === 'terminal-unknown' ? null : submitted,
              ok: state.mode !== 'terminal-unknown', result: state.mode === 'terminal-unknown' ? null : metadata as NativeSaveReceipt['result'],
              source: { token: saved.sourceToken!, epoch: saved.sourceEpoch!, path, ownerId: saved.sourceOwner!, documentOwner: request.source.ownerId },
              code: state.mode === 'terminal-unknown' ? 'io-error' : null, error: null, errorTruncated: false, recoveryPath: null, outputPath: state.mode === 'terminal-unknown' ? path : null,
              outputOutcome: state.mode === 'terminal-unknown' ? 'unknown' : null };
            if (state.mode === 'silent-success') return;
            result = ['lost-reply', 'terminal-unknown'].includes(state.mode) ? { content: 'damaged reply' } : saved;
          } else if (request.operation === 'save-restart-status') {
            const prior=JSON.parse(sessionStorage.getItem('save-interruption')??'null');
            if (!prior || request.previousSave.originalRequestId!==prior.id || request.source.ownerId!==prior.owner ||
                request.submittedDigest!==await digest(prior.content)) throw new Error('Original request identity changed');
            if (request.acknowledge) result={status:'acknowledged'};
            else if (state.mode==='restart-saved') {
              const file={name:'one.md',filePath:'D:/one.md',assetRoot:'D:/',content:prior.content,fileVersion:'restored-exact',encoding:'utf-8' as const,lineEnding:'lf' as const,fileKind:'markdown' as const};
              documents.set(file.filePath,file);
              const saved = source().savedDocument({ ...request, operation: 'save', path: file.filePath }, file);
              (state.restartTokens ??= []).push(saved.sourceToken!);
              result = { status: 'saved', saved };
              await state.beforeRestartReply?.();
            } else result={status:state.mode==='restart-picker'?'not-committed':'unknown'};
          } else if (request.operation === 'cancel-save-selection') {
            const receipt = state.receipt;
            if (!receipt?.selection || request.targetRequestId !== receipt.originalRequestId ||
              request.source.hostSessionId !== receipt.hostSessionId || request.source.frontendEpoch !== receipt.frontendEpoch ||
              request.source.ownerId !== receipt.ownerId) throw new Error('Selector identity mismatch');
            // The primary reply is lost. The original terminal receipt is all the caller has.
            state.receipt = { ...receipt, selection: undefined, state: 'terminal', ok: false, code: 'cancelled', outputOutcome: 'not-committed' };
            result = state.receipt;
          } else if (request.operation === 'export-markdown' && state.exportMarkdown) {
            result = { content: '', filePath: await state.exportMarkdown(request.content) };
          } else if (request.operation === 'save-status') result = state.receipt;
          else if (request.operation === 'save-ack') result = { content: '', acknowledged: true };
          else if (request.operation === 'stat') result = { filePath: request.path, exists: true, fileVersion: documents.get(request.path)?.fileVersion ?? 'v1' };
          else if (request.operation === 'read') result = documents.get(request.path);
          else if (request.operation === 'locate-image') result = { relativePath: null };
          else if (request.operation === 'confirm-image') result = { content: '' };
          else if (request.operation === 'cancel-request') return;
          else throw new Error('Unexpected save fixture operation: ' + request.operation);
          emit({ type: 'file-result', requestId: request.requestId, ok: true, error: null, result });
        })();
      },
    };
    Object.assign(window, { saveRecoveryNative: state, chrome: { webview } });
  }, mode);
}

export async function openSaveRecoveryNative(page: Page, mode: SaveMode, paired = false) {
  await installSaveRecoveryNative(page, mode);
  if (mode === 'associated-copy' || mode === 'detached-copy') {
    await page.route('https://moon-file.local/image?**', route => route.fulfill({
      contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'),
    }));
  }
  await page.route('**/__save_recovery_seed__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated save seed</title>' }));
  await page.goto('/__save_recovery_seed__');
  await page.evaluate(async ({storageUrl, mode, paired}) => {
    const { ReaderStorage } = await import(/* @vite-ignore */ storageUrl) as typeof import('../../lib/reader-storage');
    const storage = new ReaderStorage(); await storage.load();
    const imported: ReaderDocument[] = [
      { id: 'save-one', name: 'one.md', content: '# Original', draft: '# Human draft 中文', origin: '本地导入', addedAt: 1, filePath: 'D:/one.md', assetRoot: 'D:/', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' },
      { id: 'save-two', name: 'two.md', content: '# Other', draft: '# Other draft', origin: '本地导入', addedAt: 2, filePath: 'D:/two.md', assetRoot: 'D:/', fileVersion: 'v1', encoding: 'utf-8', lineEnding: 'lf', fileKind: 'markdown' },
    ];
    if (mode === 'detached-copy') imported[0].content = '# Original\n\n![local](figures/plot.png) ![remote](https://example.invalid/image.png)';
    if (mode === 'associated-copy') {
      imported[0].content += '\n\n![local](figures/plot.png)';
      imported[0].draft += '\n\n![local](figures/plot.png)';
    }
    if (mode === 'pending-check') {
      delete imported[1].filePath;
      delete imported[1].assetRoot;
      delete imported[1].fileVersion;
    }
    await storage.save({ imported, activeId: 'save-one', ...(paired ? {comparison:{
      left:'save-one',right:'save-two',focus:'left' as const,ratio:50,sync:false,positions:{},
    }} : {}) }); storage.close();
  }, {storageUrl: '/@fs/' + resolve('lib/reader-storage.ts').replaceAll('\\', '/'), mode, paired});
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state', 'saved');
  await expect(page.locator('.save-control[data-document="save-one"]')).toHaveAttribute('data-status','write');
  // The packaged desktop splash still intercepts shortcuts until the workspace is interactive.
  await expect(page.locator('#root[inert]')).toHaveCount(0);
}
