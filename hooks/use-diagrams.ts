import { useCallback, useEffect, useRef, type RefObject } from 'react';

export function useDiagrams(reader: RefObject<HTMLElement | null>, contentKey: string, dark: boolean, t: (key: string) => string, enabled = true) {
  const monitor = useRef<{ watch: (scope: Element) => void; observer: IntersectionObserver } | null>(null);
  // Editor node views can be replaced without changing the Markdown, for example
  // when ProseMirror first decorates the document. Register the actual new DOM.
  const registerContent = useCallback((scope: Element) => {
    monitor.current?.watch(scope);
    return () => scope.querySelectorAll('.mermaid-block').forEach(block => monitor.current?.observer.unobserve(block));
  }, []);
  useEffect(() => {
    const root = reader.current;
    if (!root || !enabled) return;
    let cancelled = false;
    const jobs = new WeakSet<Element>();
    const draw = async (block: HTMLElement) => {
      if (jobs.has(block)) return;
      jobs.add(block);
      const output = block.querySelector<HTMLElement>('.mermaid-output')!;
      output.textContent = t('正在绘制图表…'); block.dataset.diagramState = 'loading';
      try {
        const source = block.querySelector('.mermaid-source code')?.textContent ?? '';
        const { renderMermaid } = await import('@/lib/mermaid-renderer');
        if (cancelled || !block.isConnected) return;
        const result = await renderMermaid(source, dark);
        if (cancelled || !block.isConnected) return;
        const frame = document.createElement('iframe');
        frame.title = t('Mermaid 图表'); frame.setAttribute('sandbox', '');
        frame.style.aspectRatio = String(result.ratio);
        frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html,body{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${dark ? '#98a3ad' : '#6b747d'} 38%,transparent) transparent;color-scheme:${dark ? 'dark' : 'light'};margin:0;height:100%;overflow:auto;background:transparent}body{display:flex;align-items:center;justify-content:center}svg{max-width:100%!important;max-height:100%;height:auto}</style>${result.svg}`;
        output.replaceChildren(frame); block.dataset.diagramState = 'ready';
      } catch {
        if (cancelled || !block.isConnected) return;
        output.textContent = t('图表无法绘制，请检查语法；最多 300 条边、30000 字符，不支持图表内配置。');
        const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = t('重试');
        retry.onclick = () => { jobs.delete(block); void draw(block); };
        output.append(retry); block.dataset.diagramState = 'error';
        block.querySelector('details')?.setAttribute('open', '');
      }
    };
    // Reading and editing pass a document-height content node. Keep registration
    // scoped to that node, but measure proximity against its own scrolling pane.
    const viewport = root.closest('.reader-scroll') ?? root;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) { observer.unobserve(entry.target); void draw(entry.target as HTMLElement); }
    }, { root: viewport, rootMargin: '400px' });
    function watch(scope: Element) {
      scope.querySelectorAll<HTMLElement>('[data-reader-label]').forEach(element => { element.textContent = t(element.dataset.readerLabel!); });
      scope.querySelectorAll('.mermaid-block').forEach(block => observer.observe(block));
    }
    monitor.current = { watch, observer };
    watch(root);
    return () => { cancelled = true; monitor.current = null; observer.disconnect(); };
  }, [reader, contentKey, dark, t, enabled]);
  return registerContent;
}
