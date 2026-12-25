import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  NativeFileError,
  requestNativeFile,
  type FileBridge,
} from '@/lib/native-files';
import type { ImageOccurrence } from '@/lib/markdown-image-reference';
import { MaloIcon } from './malo-icon';
import { DialogFrame } from './dialog-frame';
import { ViewedImageAiAction, viewedRaster } from './image-ai-action';
import { Button } from './ui/button';
import './markdown-image-tools.css';

type Context = {
  source: string;
  documentPath?: string;
  assetWritePath?: string;
  writable: boolean;
};
type Props = {
  t: (key: string) => string;
  recognize: (file: File) => Promise<void>;
  resolve: (id: string) => Context | null | undefined;
  apply: (
    id: string,
    expected: string,
    from: number,
    to: number,
    replacement: string,
  ) => boolean | Promise<boolean>;
};
const selector = 'img[data-markdown-image]';
function owner(image: HTMLImageElement) {
  return image.closest<HTMLElement>('[data-link-document]')?.dataset
    .linkDocument;
}
function bridge() {
  return (window as Window & { chrome?: { webview?: FileBridge } }).chrome
    ?.webview;
}
function escapedPath(path: string) {
  return path
    .split('/')
    .map((part) =>
      encodeURIComponent(part).replace(/[()]/g, (c) =>
        c === '(' ? '%28' : '%29',
      ),
    )
    .join('/');
}
function occurrence(image: HTMLImageElement): ImageOccurrence | null {
  const href = image.dataset.markdownImage || image.getAttribute('src') || '';
  const editor = image.closest('.ProseMirror');
  if (!editor)
    return image.dataset.imageOccurrence === undefined
      ? null
      : {
          href,
          occurrence: Number(image.dataset.imageOccurrence),
          total: Number(image.dataset.imageTotal),
        };
  const matches = Array.from(
    editor.querySelectorAll<HTMLImageElement>(selector),
  ).filter(
    (node) => (node.dataset.markdownImage || node.getAttribute('src')) === href,
  );
  return { href, occurrence: matches.indexOf(image), total: matches.length };
}

export function MarkdownImageTools(props: Props) {
  const latest = useRef(props);
  const [image, setImage] = useState<HTMLImageElement | null>(null),
    element = useRef<HTMLImageElement | null>(null);
  useLayoutEffect(() => {
    latest.current = props;
    element.current = image;
  }, [props, image]);
  const [proposal, setProposal] = useState<{
    description: string;
    image?: string;
    commit: () => Promise<void>;
  } | null>(null);
  const [found, setFound] = useState<string>();
  const [position, setPosition] = useState({ left: 0, top: 0 }),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{
    id: string;
    source: string;
    from: number;
    replacement: string;
    before: string;
  } | null>(null);
  const [, refresh] = useState(0);
  const overlay = useRef<HTMLFieldSetElement>(null),
    pinned = useRef(false),
    file = useRef<HTMLInputElement>(null);
  const recovered = useRef(new WeakMap<HTMLImageElement, string>());
  const attempt = useRef(new WeakSet<HTMLImageElement>());
  const working = useRef(false);
  useEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    const locating = new Map<
      string,
      Promise<{ relativePath: string | null }>
    >();
    let lookupTail: Promise<unknown> = Promise.resolve(),
      automaticLookups = 0;
    const clear = () => {
      clearTimeout(timer);
    };
    const show = (target: HTMLImageElement) => {
      clear();
      if (element.current !== target) {
        pinned.current = false;
        setMessage('');
      }
      setImage(target);
      setFound(recovered.current.get(target));
      if (target.complete && !target.naturalWidth) void locate(target, true);
    };
    const locate = async (target: HTMLImageElement, explicit = false) => {
      const id = owner(target),
        href = target.dataset.markdownImage,
        native = bridge();
      if (
        !id ||
        !href ||
        !native ||
        target.hasAttribute('data-image-restricted') ||
        attempt.current.has(target) ||
        /^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(href)
      )
        return;
      const path = latest.current.resolve(id)?.documentPath;
      if (!path) return;
      try {
        const link = decodeURIComponent(href),
          key = path + '\0' + link;
        let request = locating.get(key);
        if (!request) {
          if (!explicit && automaticLookups >= 8) return;
          automaticLookups++;
          request = lookupTail.then(() =>
            alive && target.isConnected
              ? requestNativeFile(native, {
                  operation: 'locate-image',
                  path,
                  link,
                })
              : { relativePath: null },
          );
          locating.set(key, request);
          lookupTail = request
            .catch(() => {})
            .finally(() => locating.delete(key));
        }
        attempt.current.add(target);
        const found = await request;
        if (
          !alive ||
          !found.relativePath ||
          !target.isConnected ||
          owner(target) !== id ||
          target.dataset.markdownImage !== href ||
          target.naturalWidth
        )
          return;
        const parent = path.replace(/[\\/][^\\/]+$/, '').replaceAll('\\', '/');
        recovered.current.set(target, found.relativePath);
        if (element.current === target) setFound(found.relativePath);
        target.src =
          'https://moon-file.local/image?path=' +
          encodeURIComponent(parent + '/' + found.relativePath);
        refresh((value) => value + 1);
      } catch {
        /* Missing, unsupported and unavailable images retain manual replacement. */
      }
    };
    const over = (event: Event) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        working.current ||
        (!element.current && !(target instanceof HTMLImageElement)) ||
        document.querySelector('dialog[open]')
      )
        return;
      if (
        target instanceof HTMLImageElement &&
        target.matches(selector) &&
        owner(target)
      )
        show(target);
      else if (overlay.current?.contains(target)) clear();
      else if (element.current && !pinned.current) {
        clear();
        timer = setTimeout(() => {
          if (!pinned.current) setImage(null);
        }, 240);
      }
    };
    const down = (event: PointerEvent) => {
      if (overlay.current?.contains(event.target as Node)) {
        pinned.current = true;
        clear();
        return;
      }
      if (working.current || document.querySelector('dialog[open]')) return; // Keep the selected reference while previewing.
      if (event.target !== element.current) {
        pinned.current = false;
        setImage(null);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (isCompositionKey(event)) return;
      if (
        event.target === element.current &&
        event.key === 'Tab' &&
        !event.shiftKey &&
        overlay.current
      ) {
        const action = overlay.current.querySelector<HTMLButtonElement>(
          'button:not(:disabled)',
        );
        if (action) {
          event.preventDefault();
          pinned.current = true;
          action.focus();
        }
      } else if (
        event.key === 'Escape' &&
        overlay.current?.contains(event.target as Node) &&
        !document.querySelector('dialog[open]')
      ) {
        element.current?.focus({ preventScroll: true });
        pinned.current = false;
        setImage(null);
      }
    };
    const drag = (event: DragEvent) => {
      if (
        event.target instanceof HTMLImageElement &&
        event.target.matches(selector)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const broken = (event: Event) => {
      if (
        event.target instanceof HTMLImageElement &&
        event.target.matches(selector)
      ) {
        if (event.target === element.current) refresh((n) => n + 1);
        void locate(event.target);
      }
    };
    const retry = (event: Event) => {
      if (
        event.target instanceof HTMLImageElement &&
        event.target.matches(selector)
      ) {
        attempt.current.delete(event.target);
        void locate(event.target, true);
      }
    };
    const changed = (event: Event) => {
      const target = event.target;
      if (target === element.current) refresh((n) => n + 1);
      if (
        !(target instanceof HTMLImageElement) ||
        !target.matches(selector) ||
        !target.naturalWidth ||
        !target.src.startsWith('https://moon-file.local/')
      )
        return;
      const native = bridge(),
        id = owner(target),
        href = target.dataset.markdownImage;
      const path = id && latest.current.resolve(id)?.documentPath;
      if (
        !native ||
        !path ||
        !href ||
        recovered.current.has(target) ||
        /^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(href)
      )
        return;
      try {
        void requestNativeFile(native, {
          operation: 'confirm-image',
          path,
          link: decodeURIComponent(href),
        }).catch(() => {});
      } catch {
        /* malformed escape */
      }
    };
    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', over);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('dragstart', drag, true);
    document.addEventListener('error', broken, true);
    document.addEventListener('malo-broken-markdown-image', broken, true);
    document.addEventListener('malo-retry-markdown-image', retry, true);
    document.addEventListener('load', changed, true);
    return () => {
      alive = false;
      clear();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', over);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('dragstart', drag, true);
      document.removeEventListener('error', broken, true);
      document.removeEventListener('malo-broken-markdown-image', broken, true);
      document.removeEventListener('malo-retry-markdown-image', retry, true);
      document.removeEventListener('load', changed, true);
    };
  }, []);
  useEffect(() => {
    if (!image) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (!image.isConnected) {
        if (!pinned.current) setImage(null);
        return;
      }
      const r = image.getBoundingClientRect(),
        w = overlay.current?.offsetWidth ?? 190,
        h = overlay.current?.offsetHeight ?? 38;
      const left = Math.max(6, Math.min(r.left, innerWidth - w - 6)),
        top = Math.max(
          4,
          Math.min(
            r.height > h * 2 ? r.top + 4 : r.bottom + 2,
            innerHeight - h - 6,
          ),
        );
      setPosition((old) =>
        old.left === left && old.top === top ? old : { left, top },
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    const resize = new ResizeObserver(schedule);
    resize.observe(image);
    if (overlay.current) resize.observe(overlay.current);
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, true);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('scroll', schedule, true);
    };
  }, [image]);
  const id = image && owner(image),
    context = id && props.resolve(id),
    t = props.t;
  const pendingFile = useRef<((file: File) => void) | null>(null);
  useEffect(() => {
    const input = file.current;
    const cancel = () => { pendingFile.current = null; pinned.current = false; };
    input?.addEventListener('cancel', cancel);
    return () => { input?.removeEventListener('cancel', cancel); pendingFile.current = null; };
  }, [image]);
  async function readImage(target: HTMLImageElement, path?: string) {
    const ownerId = owner(target), src = target.currentSrc || target.src;
    if (working.current || !ownerId) return;
    pinned.current = true;
    const controller = new AbortController();
    try {
      working.current = true;
      setBusy(true);
      const image = await viewedRaster(target,path,controller.signal);
      if (!target.isConnected || element.current !== target || owner(target) !== ownerId ||
          src !== (target.currentSrc || target.src) || latest.current.resolve(ownerId)?.documentPath !== path) return;
      await latest.current.recognize(new File([image], 'image.png', { type: image.type }));
    } catch { setMessage('无法读取此图的像素。可在「识别图片」中打开本地原图。'); }
    finally { working.current = pinned.current = false; setBusy(false); }
  }
  async function replace(
    mode: 'located' | 'choose' | 'remove',
    image: HTMLImageElement,
    id: string,
    initial: Context,
  ) {
    if (working.current || !initial.writable) return;
    const descriptor = occurrence(image);
    if (!descriptor) return;
    const { source, documentPath, assetWritePath } = initial;
    pinned.current = true;
    setMessage('');
    const confirmCurrent = () => {
      const live = latest.current.resolve(id);
      if (
        !image.isConnected || !image.checkVisibility() ||
        owner(image) !== id ||
        !live?.writable ||
        live.source !== source ||
        live.documentPath !== documentPath ||
        live.assetWritePath !== assetWritePath
      )
        throw new Error('stale');
    };
    const apply = async (href: string | null) => {
      confirmCurrent();
      const { markdownImageReplacement } =
        await import('@/lib/markdown-image-reference');
      const patch = markdownImageReplacement(source, descriptor, href);
      if (!patch) throw new Error('stale');
      const { getEditableImageAction } =
        await import('@/lib/editable-image-reference');
      confirmCurrent();
      const direct = getEditableImageAction(image);
      if (
        !direct?.(
          href,
          source,
          source.slice(0, patch.from) + patch.text + source.slice(patch.to),
        ) &&
        !(await latest.current.apply(
          id,
          source,
          patch.from,
          patch.to,
          patch.text,
        ))
      )
        throw new Error('stale');
      setReceipt({
        id,
        source:
          source.slice(0, patch.from) + patch.text + source.slice(patch.to),
        from: patch.from,
        replacement: patch.text,
        before: source.slice(patch.from, patch.to),
      });
      pinned.current = false;
      setImage(null);
    };
    const report = (error: unknown) => {
      if (!(error instanceof NativeFileError && error.code === 'cancelled'))
        setMessage('图片引用未修改，请重新选择当前图片。');
    };
    const finish = () => {
      working.current = false;
      setBusy(false);
    };
    const propose = (description:string, commit:()=>Promise<void>, preview?:string) => {
      setProposal({description, image:preview, commit:async()=>{
        if (working.current) return;
        working.current = true;
        flushSync(() => { setProposal(null); setBusy(true); });
        try { confirmCurrent(); await commit(); }
        catch (error) { report(error); }
        finally { finish(); }
      }});
    };
    try {
      if (mode === 'remove') {
        propose(image.alt || t('当前图片'), () => apply(null));
        return;
      }
      const found = recovered.current.get(image),
        native = bridge();
      if (mode === 'choose') {
        pendingFile.current = async (picked) => {
          working.current = true;
          setBusy(true);
          try {
            if (
              picked.size > 20 * 1024 * 1024 ||
              !(
                /^image\/(png|jpeg|gif|webp)$/i.test(picked.type) ||
                (native &&
                  assetWritePath &&
                  /^image\/(?:x-ms-)?bmp$/i.test(picked.type))
              )
            )
              throw new Error('image');
            const data = await new Promise<string>((resolve, reject) => {
              const r = new FileReader();
              r.onload = () =>
                typeof r.result === 'string'
                  ? resolve(r.result)
                  : reject(new Error('unreadable-image'));
              r.onerror = reject;
              r.readAsDataURL(picked);
            });
            const probe = new Image();
            probe.src = data;
            await probe.decode();
            if (!probe.naturalWidth || !probe.naturalHeight)
              throw new Error('unreadable-image');
            confirmCurrent();
            propose(picked.name, async () => {
              if (!native || !assetWritePath) return apply(data);
              const { markdownImageReplacement } = await import('@/lib/markdown-image-reference');
              if (!markdownImageReplacement(source,descriptor,'preview.png')) throw new Error('stale');
              confirmCurrent();
              const asset = await requestNativeFile(native, {
                operation: 'insert-image',
                path: assetWritePath,
                imageBase64: data.slice(data.indexOf(',') + 1),
              });
              await apply(escapedPath(asset.relativePath));
            }, data);
          } catch (error) {
            report(error);
          } finally {
            finish();
          }
        };
        file.current?.click();
        return;
      }
      working.current = true;
      setBusy(true);
      if (found) await apply(escapedPath(found));
    } catch (error) {
      report(error);
    } finally {
      finish();
    }
  }
  const chooseReplacement = useEffectEvent((event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || working.current) return;
    const documentId = owner(target);
    const targetContext = documentId && latest.current.resolve(documentId);
    if (!documentId || !targetContext || !targetContext.writable) return;
    flushSync(() => { setImage(target); setFound(recovered.current.get(target)); });
    void replace('choose', target, documentId, targetContext);
  });
  useEffect(() => {
    document.addEventListener('malo-choose-image-replacement', chooseReplacement);
    return () => document.removeEventListener('malo-choose-image-replacement', chooseReplacement);
  }, []);
  const receiptContext = receipt && props.resolve(receipt.id);
  const receiptOwner =
    receipt &&
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-link-document]'),
    ).find(
      (node) =>
        node.dataset.linkDocument === receipt.id && node.checkVisibility(),
    );
  const undo =
    receipt &&
    receiptOwner &&
    receiptContext?.source === receipt.source &&
    receiptContext.writable
      ? createPortal(
          <div data-reader-tool className="image-repair-receipt">
            <span>{t(receipt.replacement ? '已替换图片' : '已删除图片引用')}</span>
            <Button
              variant="outline"
              onClick={async () => {
                if (
                  await props.apply(
                    receipt.id,
                    receipt.source,
                    receipt.from,
                    receipt.from + receipt.replacement.length,
                    receipt.before,
                  )
                )
                  setReceipt(null);
              }}
            >
              {t('撤销')}
            </Button>
            <Button variant="ghost" onClick={() => setReceipt(null)}>
              {t('关闭')}
            </Button>
          </div>,
          receiptOwner.closest('[data-theme]') ?? document.body,
        )
      : null;
  if (!image || !id || !context) return undo;
  const writable = context.writable && !image.closest('.compare-source-preview,.mode-split');
  const decoded = image.naturalWidth > 0;
  const inlineRepair = !decoded && image.nextElementSibling?.matches('[data-reader-tool="image-repair"]')
    ? image.nextElementSibling
    : null;
  const recoveredPreview = decoded && !!found;
  return (
    <>
      {undo}
      {proposal && <DialogFrame className="malo-image-check" title={t(proposal.image ? '预览替换图片' : '删除图片引用')}
        closeLabel={t('关闭')} busy={busy} initialFocus="[data-cancel]"
        onClose={()=>setProposal(null)}
        actions={<>
          <Button data-cancel variant="outline" disabled={busy} onClick={()=>setProposal(null)}>{t('取消')}</Button>
          <Button disabled={busy} onClick={()=>void proposal.commit()}>{t(proposal.image ? '确认替换' : '删除此处引用')}</Button>
        </>}>
        {proposal.image && <img alt={proposal.description} src={proposal.image} />}
        <p>{proposal.description}</p>
        <p>{t('只修改此处引用，其他引用和原图保留。')}</p>
      </DialogFrame>}
      {createPortal(
        <fieldset
          data-reader-tool
          className="markdown-image-tools"
          ref={overlay}
          style={position}
          aria-label={t('图片工具')}
        >
          {decoded && <Button variant="outline" disabled={busy} onClick={()=>void readImage(image,context.documentPath)}>
            <MaloIcon name="recognize"/>{t('本地识别')}
          </Button>}
          {decoded && (
            <ViewedImageAiAction
              key={id + ':' + image.src}
              element={element}
              documentPath={context.documentPath}
              title={image.alt || t('图片')}
              t={t}
            />
          )}
          {writable && recoveredPreview && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void replace('located', image, id, context)}
            >
              {t('采用已找回的图片')}
            </Button>
          )}
          {writable && (decoded || image.complete && !inlineRepair) && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void replace('choose', image, id, context)}
            >
              {t('替换图片')}
            </Button>
          )}
          {writable && !inlineRepair && (
            <Button variant="ghost" disabled={busy} onClick={()=>void replace('remove',image,id,context)}>
              {t('删除图片')}
            </Button>
          )}
          {message && (inlineRepair
            ? createPortal(<output>{t(message)}</output>, inlineRepair)
            : <output>{t(message)}</output>)}
          <input
            type="file"
            accept={
              'image/png,image/jpeg,image/gif,image/webp' +
              (context.assetWritePath ? ',image/bmp,.bmp' : '')
            }
            hidden
            ref={file}
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              event.target.value = '';
              if (chosen) pendingFile.current?.(chosen);
              pendingFile.current = null;
            }}
          />
        </fieldset>,
        image.closest('[data-theme]') ?? document.body,
      )}
    </>
  );
}
