import { useCallback, useLayoutEffect, useRef } from 'react';
import type { SourceVersion } from '@/lib/document-intelligence';
import type { OriginalSource } from '@/lib/original-source';
import type { OriginalSelectableText } from '@/lib/original-selectable-text';
import { originalTextRange, validOriginalTextLocator, type OriginalTextLocator } from '@/lib/original-text-selection';
import { sameOriginalVersion } from '@/lib/structured-proofreading';
import { settleReadingNavigation } from '@/lib/reading-navigation';

type Options = {
  documentId: string;
  versions: readonly SourceVersion[];
  version?: SourceVersion;
  source?: OriginalSource;
  pageIndex: number;
  sourceError?: string;
  text: { current: OriginalSelectableText | null };
  pane: { current: HTMLElement | null };
  busy: () => boolean;
  show: (version: SourceVersion, pageIndex: number, index: number) => void;
  onLocated: () => void;
};
type Pending = {
  target: OriginalTextLocator;
  entered: boolean;
  placing: boolean;
  finish: (value: boolean) => void;
};

/** One bounded citation navigation over the existing source session/TextLayer.
 * Readiness is event-driven; the timer only abandons unavailable originals.
 */
export function useOriginalCitation(options: Options) {
  const latest = useRef(options), pending = useRef<Pending | null>(null);
  const cancel = useCallback(() => pending.current?.finish(false), []);
  const refresh = useCallback(() => {
    const job = pending.current, current = latest.current;
    if (!job) return;
    const target = job.target;
    if (current.documentId !== target.documentId || current.busy() ||
      !current.versions.some(version => sameOriginalVersion(version, target.source))) { job.finish(false); return; }
    const selected = !!current.version && sameOriginalVersion(current.version, target.source) && current.pageIndex === target.pageIndex;
    if (job.entered && !selected) { job.finish(false); return; }
    if (!selected) return;
    const source = current.source;
    if (current.sourceError || source && sameOriginalVersion(source.source, target.source) &&
      (target.pageIndex >= source.pageCount || source.kind !== 'pdf' || source.textCopyAllowed === false)) { job.finish(false); return; }
    const read = current.text.current, pane = current.pane.current;
    if (!pane?.clientHeight || !read?.available() || !sameOriginalVersion(read.page.source, target.source) || read.page.pageIndex !== target.pageIndex) return;
    job.entered = true;
    const range = originalTextRange(read.root, read.page, target);
    if (!range) { job.finish(false); return; }
    const selection = read.root.ownerDocument.defaultView?.getSelection(), element = range.startContainer.parentElement;
    if (!selection || !element) { job.finish(false); return; }
    current.onLocated();
    selection.removeAllRanges(); selection.addRange(range);
    job.placing = true;
    settleReadingNavigation(pane, element, () => {
      pane.scrollTop += range.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight * .35;
    }, { recordReturn: false, isValid: () => pending.current === job && read.available(), onFinish: value => job.finish(value) });
    job.placing = false;
  }, []);
  useLayoutEffect(() => { latest.current = options; refresh(); });
  useLayoutEffect(() => cancel, [options.documentId, cancel]);
  const reveal = useCallback((input: OriginalTextLocator): Promise<boolean> => {
    cancel();
    const current = latest.current;
    if (!validOriginalTextLocator(input) || input.documentId !== current.documentId || current.busy()) return Promise.resolve(false);
    const index = current.versions.findIndex(version => sameOriginalVersion(version, input.source));
    if (index < 0) return Promise.resolve(false);
    const target = structuredClone(input);
    return new Promise(resolve => {
      let ended = false;
      const job: Pending = { target, entered: false, placing: false, finish: () => {} };
      const interrupt = () => { if (!job.placing) job.finish(false); };
      const visibility = () => { if (document.hidden) interrupt(); };
      const navigation = (event: Event) => {
        const detail = (event as CustomEvent<{ documentId?: string; view?: HTMLElement }>).detail;
        if (detail?.documentId === target.documentId || detail?.view === latest.current.pane.current) interrupt();
      };
      const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
      const timer = setTimeout(() => job.finish(false), 5000);
      job.finish = value => {
        if (ended) return;
        ended = true; clearTimeout(timer);
        events.forEach(type => document.removeEventListener(type, interrupt, true));
        document.removeEventListener('visibilitychange', visibility);
        document.removeEventListener('workspace-find-object', navigation);
        document.removeEventListener('malo-reading-navigation-start', navigation);
        if (pending.current === job) pending.current = null;
        resolve(value);
      };
      pending.current = job;
      events.forEach(type => document.addEventListener(type, interrupt, { capture: true, passive: true }));
      document.addEventListener('visibilitychange', visibility);
      document.addEventListener('workspace-find-object', navigation);
      document.addEventListener('malo-reading-navigation-start', navigation);
      try { current.show(current.versions[index], target.pageIndex, index); refresh(); }
      catch { job.finish(false); }
    });
  }, [cancel, refresh]);
  return { reveal, refresh, cancel };
}
