import { installNativeSourceMock, type NativeSourceMock } from './native-source-mock';
import type {Page} from '@playwright/test';
type Request = { operation: string; requestId: string; path?: string; content?: string };
type Fixture = { calls: Request[]; image: string; hold: boolean; pending?: Request; failure?: string; version: string; emit: (data: unknown) => void; release: () => void };
export type FixtureWindow = Window & { snapshotFixture: Fixture };
export async function installExportFiles(page:Page,original:string) {
  await installNativeSourceMock(page);
  await page.addInitScript(original => {
    const listeners = new Set<(event: MessageEvent) => void>();
    let sources: NativeSourceMock | undefined;
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    const state: Fixture = { calls: [], image: 'first', hold: false, version: 'version-one', emit,
      release: () => { if (state.pending) { replyImage(state.pending); state.pending = undefined; } },
    };
    function replyImage(request: Request) {
      if(!state.image){emit({type:'file-result',requestId:request.requestId,ok:false,error:{code:'not-found'}});return;}
      emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', dataUrl: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><text>' + state.image + '</text></svg>') } });
    }
    Object.assign(window, { snapshotFixture: state, chrome: { webview: {
      addEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: (event: MessageEvent) => void) => listeners.delete(listener),
      postMessage: (message: string) => {
        sources ??= window.createNativeSourceMock({ emit, resolveDocument: () => null }); window.__nativeSourceMock = sources;
        if (sources.handle(message) || !message.startsWith('file:')) return;
        const request = JSON.parse(message.slice(5)) as Request; state.calls.push(request);
        if (request.operation === 'read-image') { if (state.hold) state.pending = request; else queueMicrotask(() => replyImage(request)); }
        else if (request.operation === 'stat') queueMicrotask(() => emit({ type: 'file-result', requestId: request.requestId, ok: true, result: { filePath: request.path, exists: true, fileVersion: state.version } }));
        else if (request.operation === 'preview-pdf' || request.operation.startsWith('export-')) queueMicrotask(() => emit(state.failure ? { type: 'file-result', requestId: request.requestId, ok: false, error: { code: state.failure, outputOutcome: 'not-committed' } } : { type: 'file-result', requestId: request.requestId, ok: true, result: { content: '', filePath: request.operation === 'preview-pdf' ? '' : 'D:/output.pdf' } }));
      },
    } } });
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({ imported: [{ id: 'human', name: 'human.md', content: original, origin: '本地导入', addedAt: 1, filePath: 'D:/human.md', assetRoot: 'D:/', fileVersion: 'version-one' }], activeId: 'human' }));
  }, original);
}
