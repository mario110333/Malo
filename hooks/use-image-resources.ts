import { useEffect, useRef, useState, type RefObject } from 'react';

export function retryImage(image: HTMLImageElement) {
  const source = image.getAttribute('src');
  if (!source) return;
  image.removeAttribute('src');
  image.setAttribute('src', source);
  image.dispatchEvent(new Event('malo-retry-markdown-image',{bubbles:true}));
}

export function useImageResources(
  reader: RefObject<HTMLElement | null>,
  version: string,
  t: (key: string) => string,
  enabled = true,
  inlineRetry = true,
  allowReplace = true,
) {
  const lastLocated = useRef<HTMLImageElement | null>(null);
  const [state, setState] = useState<{ version: string; images: HTMLImageElement[] }>({ version, images: [] });
  useEffect(() => {
    const root = reader.current;
    const failed = new Set<HTMLImageElement>();
    const buttons = new Map<HTMLImageElement, HTMLElement>();
    let disposed = false;
    const publish = () => {
      if (disposed) return;
      for (const image of failed) if (!root?.contains(image)) {
        failed.delete(image); buttons.get(image)?.remove(); buttons.delete(image);
      }
      if (lastLocated.current && !failed.has(lastLocated.current)) lastLocated.current = null;
      const images = [...failed].sort((a,b)=>a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
      setState(previous => previous.version === version && previous.images.length === images.length &&
        previous.images.every((image, index) => image === images[index]) ? previous : { version, images });
    };
    publish();
    if (!root || !enabled) return;
    const failure = (image: HTMLImageElement) => {
      if (failed.has(image) || !root.contains(image)) return;
      failed.add(image);
      if (inlineRetry || image.closest('[data-image-shell],.preserved-markdown')) {
        const actions = document.createElement('span');
        actions.className = 'image-failure-actions';
        actions.contentEditable = 'false';
        actions.dataset.readerTool = 'image-repair';
        const caption = document.createElement('span');
        const restricted = image.hasAttribute('data-image-restricted');
        caption.textContent = t(restricted ? '外链图片未读取' : '图片未能加载');
        actions.append(caption);
        const add = (label: string, run: () => void) => {
          const button = document.createElement('button');
          button.type = 'button'; button.textContent = t(label);
          button.onmousedown = event => event.preventDefault();
          button.onclick = event => { event.preventDefault(); event.stopPropagation(); run(); };
          actions.append(button);
        };
        if (!restricted) add('重试图片', () => retryImage(image));
        if (allowReplace && image.hasAttribute('data-markdown-image') && image.closest('[data-link-document]')) {
          add('替换图片', () => image.dispatchEvent(new Event('malo-choose-image-replacement', { bubbles:true })));
        }
        buttons.set(image, actions); image.after(actions);
      }
      image.dispatchEvent(new Event('malo-broken-markdown-image',{bubbles:true}));
      publish();
    };
    const loaded = (image: HTMLImageElement) => {
      if (!failed.delete(image)) return;
      buttons.get(image)?.remove(); buttons.delete(image); publish();
    };
    const check = (image: HTMLImageElement) => {
      if (image.hasAttribute('data-image-restricted') ||
          image.complete && image.getAttribute('src') && !image.naturalWidth) failure(image);
      else if (image.naturalWidth) loaded(image);
    };
    const error = (event: Event) => { if (event.target instanceof HTMLImageElement) failure(event.target); };
    const load = (event: Event) => { if (event.target instanceof HTMLImageElement) loaded(event.target); };
    root.addEventListener('error', error, true); root.addEventListener('load', load, true);
    root.querySelectorAll<HTMLImageElement>('img').forEach(check);
    // Editable images can be added, removed or relinked without remounting the editor.
    // Inspect only changed image subtrees; ordinary text input needs no whole-document scan.
    const observer = !inlineRetry ? new MutationObserver(records => {
      let removed = false;
      for (const record of records) {
        if (record.type === 'attributes' && record.target instanceof HTMLImageElement) {
          loaded(record.target); check(record.target);
        }
        for (const node of record.addedNodes) if (node instanceof Element) {
          if (node instanceof HTMLImageElement) check(node);
          else node.querySelectorAll<HTMLImageElement>('img').forEach(check);
        }
        if (record.removedNodes.length && failed.size) removed = true;
      }
      if (removed) publish();
    }) : null;
    observer?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    return () => {
      lastLocated.current = null;
      disposed = true; observer?.disconnect(); buttons.forEach(button => button.remove());
      root.removeEventListener('error', error, true); root.removeEventListener('load', load, true);
    };
  }, [reader, version, t, enabled, inlineRetry, allowReplace]);
  const images = enabled && state.version === version ? state.images : [];
  return {
    count: images.length,
    restricted: images.filter(image=>image.hasAttribute('data-image-restricted')).length,
    retry: () => images.filter(image => reader.current?.contains(image)).forEach(retryImage),
    locate: () => {
      const available = images.filter(image => reader.current?.contains(image));
      const previous = lastLocated.current ? available.indexOf(lastLocated.current) : -1;
      const image = available[(previous + 1) % available.length];
      lastLocated.current = image ?? null;
      image?.scrollIntoView({ block: 'center', behavior: 'instant' });
      image?.focus({preventScroll:true});
    },
  };
}
