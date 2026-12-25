import { isCompositionKey } from '@/lib/keyboard-composition';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import { captureEditorLink, editorBusy } from '@/lib/editor-session';
import { localLinkMetadataPath, localLinkSignature, linkKind, type LinkSide, type LocalLinkContext } from '@/lib/local-links';
import { NativeFileError, requestNativeFile, type FileBridge } from '@/lib/native-files';
import type { NativeLocalLinkInfo } from '@/lib/native-file-contract';
import type { LinkDescriptor } from '@/lib/markdown-link-target';
import type { LocalLinkCommand } from '@/lib/local-link-events';

type Options = {
  bridge?: FileBridge; getDocument: (id: string) => ReaderDocument | undefined;
  sideOfDocument: (id: string, preferred?: LinkSide) => LinkSide | undefined; navigation: () => number; closing: () => boolean;
  openInternal: (context: LocalLinkContext, path: string, fragment: string, signal: AbortSignal) => Promise<boolean>;
  openAnchor: (context: LocalLinkContext, fragment: string) => Promise<boolean>;
  openExisting: (context: LocalLinkContext, path: string) => Promise<boolean>;
  repair: (context: LocalLinkContext, href: string) => Promise<boolean>;
  toast: (message: string) => void; t: (key: string) => string;
};
export type LocalLinkDialogState = { context: LocalLinkContext; info?: NativeLocalLinkInfo; error?: string; pending: boolean; candidate?: { href: string; info: NativeLocalLinkInfo } };
const code = (error: unknown) => error instanceof Error ? error instanceof NativeFileError ? error.code : error.message : 'link-failed';
export function useLocalLinks(options: Options) {
  'use no memo';
  const latest = useRef(options); useLayoutEffect(() => { latest.current = options; });
  const [state, setState] = useState<LocalLinkDialogState | null>(null);
  const dialogGeneration = useRef(0), pending = useRef(new Set<string>()), pendingTargets = useRef(new Set<string>());
  const navigation = useRef(new Map<LinkSide, AbortController>());
  const current = useCallback((context: LocalLinkContext) => {
    const value = latest.current, doc = value.getDocument(context.documentId);
    return !value.closing() && !!doc && !['composition', 'operation'].includes(editorBusy(context.documentId) ?? '') && localLinkSignature(doc) === context.signature && value.sideOfDocument(context.documentId, context.side) === context.side && value.navigation() === context.navigation;
  }, []);
  const contextFor = useCallback((documentId: string, descriptor: LinkDescriptor, element?: Element): LocalLinkContext | null => {
    const pane = element?.closest<HTMLElement>('.compare-pane')?.dataset.side;
    const value = latest.current, doc = value.getDocument(documentId),
      side = value.sideOfDocument(documentId, pane === 'left' || pane === 'right' ? pane : undefined);
    if (!doc || !side || !descriptor.href || value.closing() || ['composition', 'operation'].includes(editorBusy(documentId) ?? '')) return null;
    const root = element?.closest<HTMLElement>('[data-link-view]');
    return { documentId, name: doc.displayName || doc.name, side, href: descriptor.href, object: root?.dataset.linkView === 'source' || descriptor.position !== undefined ? 'source' : 'body', signature: localLinkSignature(doc), navigation: value.navigation(), sourcePath: doc.filePath, descriptor, editorTarget: captureEditorLink(documentId, descriptor) ?? undefined, view: element?.closest<HTMLElement>('.reader-scroll, .compare-scroll') ?? undefined, readOnly: !!doc.locked || !!doc.structured };
  }, []);
  const cancel = useCallback(() => { dialogGeneration.current++; setState(null); }, []);
  const inspect = useCallback(async (context: LocalLinkContext) => {
    if (!current(context)) throw new Error('link-stale');
    if (!latest.current.bridge) throw new Error('link-browser');
    const result = await requestNativeFile(latest.current.bridge, { operation: 'link-target', path: context.sourcePath, link: context.href, action: 'inspect' });
    if (!current(context)) throw new Error('link-stale');
    if (!result.info) throw new Error('invalid-result');
    return result.info;
  }, [current]);
  const menu = useCallback(async (context: LocalLinkContext) => {
    navigation.current.get(context.side)?.abort();
    const generation = ++dialogGeneration.current;
    setState({ context, pending: linkKind(context.href) === 'local' });
    if (linkKind(context.href) !== 'local') { if (linkKind(context.href) === 'unsupported') setState({ context, pending: false, error: 'link-protocol' }); return; }
    try { const info = await inspect(context); if (generation === dialogGeneration.current) setState({ context, info, error: info.code ?? (info.kind === 'file' && info.association === 'none' ? 'link-no-association' : info.association === 'self' && !info.textReadable ? 'link-default-is-malo' : undefined), pending: false }); }
    catch (error) { if (generation === dialogGeneration.current) setState({ context, error: code(error), pending: false }); }
  }, [inspect]);
  const captureReturn = useCallback((context: LocalLinkContext) => {
    if (context.object === 'source') document.dispatchEvent(new CustomEvent('workspace-find-navigation', { detail: { documentId: context.documentId, object: 'source' } }));
    else if (context.view) document.dispatchEvent(new CustomEvent('malo-reading-jump', { detail: { view: context.view } }));
  }, []);
  const follow = useCallback(async (context: LocalLinkContext, action: 'auto' | 'internal' | 'default' | 'choose' | 'reveal' | 'copy' = 'auto', supplied?: NativeLocalLinkInfo, destination?: string) => {
    const requestContext = destination ? { ...context, href: destination } : context;
    const key = context.documentId + '\n' + requestContext.href + '\n' + action;
    if (pending.current.has(key)) return;
    pending.current.add(key);
    const generation = dialogGeneration.current;
    const controller = new AbortController();
    if (action !== 'copy' && action !== 'reveal') { navigation.current.get(context.side)?.abort(); navigation.current.set(context.side, controller); }
    const active = () => current(context) && !controller.signal.aborted;
    const finish = () => { if (generation === dialogGeneration.current) cancel(); };
    setState(previous => previous?.context === context ? { ...previous, pending: true } : previous);
    let targetKey = '';
    let observed = supplied;
    try {
      if (!active()) throw new Error('link-stale');
      const kind = linkKind(requestContext.href);
      if (kind === 'unsupported') throw new Error('link-protocol');
      if (kind === 'web' && action === 'auto') { window.open(requestContext.href, '_blank', 'noopener,noreferrer'); finish(); return; }
      if (kind === 'anchor' && (action === 'auto' || action === 'internal')) { captureReturn(context); await latest.current.openAnchor(requestContext, decodeURIComponent(requestContext.href.slice(1))); finish(); return; }
      if (!latest.current.bridge) {
        const path = localLinkMetadataPath(context.sourcePath, requestContext.href);
        if (path && action === 'auto' && await latest.current.openExisting(requestContext, path)) { finish(); return; }
        throw new Error('link-browser');
      }
      const info = supplied ?? await inspect(requestContext);
      observed = info;
      if (!active()) throw new Error('link-stale');
      const acquiredKey = info.path.toLowerCase() + '\n' + (action === 'auto' ? info.textReadable ? 'internal' : 'default' : action);
      if (pendingTargets.current.has(acquiredKey)) return;
      pendingTargets.current.add(acquiredKey); targetKey = acquiredKey;
      if (action !== 'copy' && action !== 'reveal' && info.kind !== 'file' && info.kind !== 'folder') throw new Error(info.code ?? 'not-found');
      if (action === 'internal' || action === 'auto' && info.textReadable) {
        if (!info.textReadable) throw new Error('link-not-readable');
        await requestNativeFile(latest.current.bridge, { operation: 'link-target', path: context.sourcePath, link: requestContext.href, action: 'internal' });
        if (!active()) throw new Error('link-stale');
        // Cross-document history is committed by the caller after a successful switch.
        await latest.current.openInternal(requestContext, info.path, info.fragment, controller.signal); finish(); return;
      }
      const result = await requestNativeFile(latest.current.bridge, { operation: 'link-target', path: context.sourcePath, link: requestContext.href, action: action === 'auto' ? 'default' : action });
      if (result.outcome === 'handed-off') latest.current.toast(latest.current.t(info.fragment || info.ignoredQuery ? '已交给系统打开整个目标，未执行页内定位。' : '已交给系统打开。'));
      else if (result.outcome === 'chooser-returned') latest.current.toast(latest.current.t('已请求系统打开方式。'));
      else if (result.outcome === 'copied') latest.current.toast(latest.current.t('路径已复制'));
      finish();
    } catch (error) {
      if (generation === dialogGeneration.current && !controller.signal.aborted && editorBusy(context.documentId) !== 'composition' && code(error) !== 'cancelled') setState(previous => code(error) === 'link-stale' && previous?.context !== context ? previous : ({ ...(previous?.context === context ? previous : { context, info: destination ? undefined : observed }), error: code(error), pending: false }));
    } finally { pending.current.delete(key); if (targetKey) pendingTargets.current.delete(targetKey); if (navigation.current.get(context.side) === controller) navigation.current.delete(context.side); setState(previous => previous?.context === context ? { ...previous, pending: false } : previous); }
  }, [cancel, captureReturn, current, inspect]);
  const pick = useCallback(async (documentId: string, folder = false, absoluteLink = false) => {
    const value = latest.current, doc = value.getDocument(documentId);
    if (!value.bridge) throw new Error('link-browser');
    if (!doc || doc.locked || value.closing() || ['composition', 'operation'].includes(editorBusy(documentId) ?? '')) throw new Error('link-locked');
    const signature = localLinkSignature(doc), path = doc.filePath;
    const result = await requestNativeFile(value.bridge, { operation: 'link-target', path, action: folder ? 'pick-folder' : 'pick-file', absoluteLink });
    if (result.outcome === 'cancelled') return;
    const after = latest.current.getDocument(documentId);
    if (!after || after.locked || localLinkSignature(after) !== signature || latest.current.closing()) throw new Error('link-stale');
    if (!result.href || !result.info) throw new Error('invalid-result');
    return { href: result.href, info: result.info };
  }, []);
  const selectTarget = useCallback(async (context: LocalLinkContext, folder: boolean, absolute: boolean) => {
    const generation = dialogGeneration.current;
    try {
      if (!current(context)) throw new Error('link-stale');
      // A locked source can still choose a one-time destination, but cannot edit it.
      const bridge = latest.current.bridge; if (!bridge) throw new Error('link-browser');
      setState(previous => previous && ({ ...previous, pending: true }));
      const result = await requestNativeFile(bridge, { operation: 'link-target', path: context.sourcePath, action: folder ? 'pick-folder' : 'pick-file', absoluteLink: absolute });
      if (!current(context)) throw new Error('link-stale');
      if (generation !== dialogGeneration.current) return;
      setState(previous => previous && ({ ...previous, pending: false, ...(result.href && result.info ? { candidate: { href: result.href, info: result.info } } : {}) }));
    } catch (error) { if (generation === dialogGeneration.current && code(error) !== 'cancelled') setState(previous => previous && ({ ...previous, error: code(error), pending: false })); }
  }, [current]);
  const repair = useCallback(async (context: LocalLinkContext, href: string) => {
    try {
      if (!current(context)) throw new Error('link-stale');
      const doc = latest.current.getDocument(context.documentId);
      if (!doc || doc.locked || editorBusy(doc.id) === 'composition') throw new Error('link-locked');
      if (!await latest.current.repair(context, href)) throw new Error('link-range');
      cancel(); latest.current.toast(latest.current.t('已更新这一处链接，可在编辑器一次撤销。'));
    } catch (error) { setState(previous => previous && ({ ...previous, error: code(error), pending: false })); }
  }, [cancel, current]);
  useEffect(() => {
    const navigationOperations = navigation.current;
    let pointer: { x: number; y: number; dragged: boolean } | null = null;
    const pointerDown = (event: PointerEvent) => { pointer = event.button === 0 && (event.target as Element)?.closest('a[href]') ? { x: event.clientX, y: event.clientY, dragged: false } : null; };
    const pointerMove = (event: PointerEvent) => { if (pointer && event.buttons && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 4) pointer.dragged = true; };
    const handle = (event: MouseEvent | KeyboardEvent, intent: 'follow' | 'menu') => {
      const target = event.target as Element | null, link = target?.closest<HTMLAnchorElement>('a[href]'), owner = link?.closest<HTMLElement>('[data-link-document]');
      if (!link || !owner) return;
      if (intent === 'follow' && event instanceof MouseEvent && event.detail > 0 && pointer?.dragged) { pointer = null; event.preventDefault(); return; }
      if (intent === 'follow') pointer = null;
      if (!event.isTrusted) { event.preventDefault(); event.stopPropagation(); return; }
      const editing = !!link.closest('[contenteditable="true"], .cm-editor');
      if (intent === 'follow' && editing && !event.ctrlKey) { event.preventDefault(); return; }
      const href = link.getAttribute('href') ?? '';
      if (intent === 'follow' && linkKind(href) === 'anchor' && !editing) return;
      event.preventDefault(); event.stopPropagation();
      const descriptor: LinkDescriptor = { href, element: link, ...(link.dataset.linkOccurrence !== undefined ? { occurrence: Number(link.dataset.linkOccurrence), total: Number(link.dataset.linkTotal) } : {}) };
      const context = contextFor(owner.dataset.linkDocument!, descriptor, link);
      if (context) void (intent === 'menu' ? menu(context) : follow(context));
    };
    const click = (event: MouseEvent) => handle(event, 'follow'), contextmenu = (event: MouseEvent) => handle(event, 'menu');
    const keydown = (event: KeyboardEvent) => {
      if (isCompositionKey(event)) return;
      if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') handle(event, 'menu');
    };
    const command = (event: Event) => { const request = (event as CustomEvent<LocalLinkCommand>).detail; if (!request.userEvent?.isTrusted) return; const context = contextFor(request.documentId, request.descriptor, request.descriptor.element); if (context) void (request.intent === 'menu' ? menu(context) : follow(context)); };
    document.addEventListener('pointerdown', pointerDown, true); document.addEventListener('pointermove', pointerMove, { capture: true, passive: true }); document.addEventListener('click', click, true); document.addEventListener('contextmenu', contextmenu, true); document.addEventListener('keydown', keydown, true); window.addEventListener('malo-link-command', command);
    return () => { for (const controller of navigationOperations.values()) controller.abort(); document.removeEventListener('pointerdown', pointerDown, true); document.removeEventListener('pointermove', pointerMove, true); document.removeEventListener('click', click, true); document.removeEventListener('contextmenu', contextmenu, true); document.removeEventListener('keydown', keydown, true); window.removeEventListener('malo-link-command', command); };
  }, [contextFor, follow, menu]);
  const followPreview = (link: HTMLAnchorElement, beside=false) => {
    const owner = link.closest<HTMLElement>('[data-link-document]')?.dataset.linkDocument;
    if (!owner || !link.isConnected) return;
    const context=contextFor(owner,{href:link.getAttribute('href')??'',element:link},link);
    if(context)void follow({...context,beside});
  };
  return { state, followPreview, cancel, follow, menu, pick, selectTarget, repair, isCurrent: current, hasNative: !!options.bridge };
}
export type LocalLinkController = ReturnType<typeof useLocalLinks>;
