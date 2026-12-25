import type { TextLayer } from 'pdfjs-dist';
import type {
  PDFPageProxy,
  TextContent,
  TextItem,
} from 'pdfjs-dist/types/src/display/api';
import type { RecognitionPage } from './document-intelligence';
import { originalTextPageKey } from './original-text-selection';

export type OriginalSelectableText = {
  page: RecognitionPage;
  root: HTMLElement;
  available: () => boolean;
  dispose: () => void;
};
function availability(lease: { root: HTMLElement | null }) {
  // Kept separately so an AI result retains only this small lease, not the
  // renderer closure/PDF page/content after the original view has ended.
  return () =>
    !!lease.root?.isConnected && !!lease.root.getClientRects().length;
}

/** Use the bundled PDF.js text layout, with our existing reliability verdict.
 * The raster and text share the PDF crop/unit/rotation viewport. Resizing only
 * scales the completed layer; it never reparses the PDF or starts recognition.
 */
export async function mountOriginalSelectableText(options: {
  TextLayer: typeof TextLayer;
  pdfPage: PDFPageProxy;
  content: TextContent;
  page: RecognitionPage;
  host: HTMLElement;
  label: string;
  signal: AbortSignal;
}): Promise<OriginalSelectableText> {
  const { pdfPage, content, page, host, signal } = options;
  signal.throwIfAborted();
  const viewport = pdfPage.getViewport({
    scale: 1,
    rotation: page.geometry.rotation,
  });
  const wrapper = host.ownerDocument.createElement('div'),
    root = host.ownerDocument.createElement('div');
  wrapper.className = 'original-text-scale';
  wrapper.style.width = `${viewport.width}px`;
  wrapper.style.height = `${viewport.height}px`;
  root.className = 'original-pdf-text-layer';
  root.setAttribute('aria-label', options.label);
  root.dataset.originalTextPage = originalTextPageKey(page);
  root.style.setProperty(
    '--total-scale-factor',
    String(viewport.scale * pdfPage.userUnit),
  );
  root.style.setProperty('--scale-round-x', '1px');
  root.style.setProperty('--scale-round-y', '1px');
  wrapper.append(root);
  host.append(wrapper);
  const lease: { root: HTMLElement | null } = { root };
  const layer = new options.TextLayer({
    textContentSource: content,
    container: root,
    viewport,
  });
  let disposed = false;
  const scale = (width: number, height: number) => {
    wrapper.style.transform = `scale(${width / viewport.width},${height / viewport.height})`;
  };
  const observer = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect;
    if (!disposed && box) scale(box.width, box.height);
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    signal.removeEventListener('abort', dispose);
    layer.cancel();
    lease.root = null;
    root.replaceChildren();
    wrapper.remove();
    options.TextLayer.cleanup();
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    await layer.render();
    signal.throwIfAborted();
    const items = content.items.filter(
      (item): item is TextItem => 'str' in item,
    );
    let blockIndex = 0;
    items.forEach((item, index) => {
      if (!item.str.trim()) return;
      const block = page.blocks[blockIndex++],
        span = layer.textDivs[index];
      if (
        !block?.range ||
        !span ||
        span.textContent !==
          page.rawText.slice(
            block.range.start,
            block.range.start + block.range.length,
          )
      )
        throw new Error('original-text-range-mismatch');
      span.dataset.originalTextRun = block.id;
    });
    if (blockIndex !== page.blocks.length)
      throw new Error('original-text-range-mismatch');
    scale(host.clientWidth, host.clientHeight);
    observer.observe(host);
    return { page, root, available: availability(lease), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
