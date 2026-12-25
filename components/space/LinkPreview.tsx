import { isCompositionKey } from '@/lib/keyboard-composition';
import { useEffect, useRef, useState } from 'react';
import { MaloIcon } from '../malo-icon';
import type { ReaderDocument } from '@/lib/documents';
import type { FileBridge } from '@/lib/native-files';
import { resolveSpaceLink, spaceError, spaceKey } from '@/lib/space-path';
import { editorValue } from '@/lib/editor-session';
import { useSpaceText } from './space-text';
import type { SpaceRead } from '@/lib/space-index';

type Preview = {
  file: SpaceRead;
  link: HTMLAnchorElement;
  owner: ReaderDocument;
  targetId?:string;
  left: number;
  top: number;
  above: boolean;
};
type Props = {
  documents: readonly ReaderDocument[];
  bridge?: FileBridge;
  follow: (link: HTMLAnchorElement,beside?:boolean) => void;
  entry: (doc: ReaderDocument) => string | undefined;
};

function excerpt(file: SpaceRead) {
  const at = file.anchorLine ?? 1;
  let start = 0;
  if (at > 1) {
    const breaks = /\r\n?|\n/g;
    for (let n = 1; n < at && breaks.exec(file.source); n++)
      start = breaks.lastIndex;
  }
  const excerpt = file.source.slice(start, start + 1300);
  const heading = /^#{1,6}[ \t]+([^\r\n]+)/.exec(excerpt);
  const body = heading ? excerpt.slice(heading[0].length) : excerpt;
  const section = body.split(/\r?\n#{1,6}[ \t]+/, 1)[0];
  return (section.trim() || body.trim() || heading?.[1] || file.summary)
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\n\s*\n/g, '\n')
    .trim()
    .slice(0, 360);
}

export default function LinkPreview({
  documents,
  bridge,
  follow,
  entry,
}: Props) {
  const t = useSpaceText();
  const [peek, set] = useState<Preview>();
  const docs = useRef(documents);
  const authority = useRef(entry);
  useEffect(() => {
    docs.current = documents;
    authority.current = entry;
  }, [documents, entry]);
  useEffect(() => {
    let current: HTMLAnchorElement | undefined;
    let controller: AbortController | undefined;
    let open = 0,
      close = 0;
    const hide = () => {
      clearTimeout(open);
      clearTimeout(close);
      controller?.abort();
      controller = undefined;
      current = undefined;
      set(undefined);
    };
    async function read(
      link: HTMLAnchorElement,
      doc: ReaderDocument,
      href: string,
    ) {
      const signal = (controller = new AbortController()).signal;
      const { createSpaceIndex } = await import('@/lib/space-index');
      if (signal.aborted || !doc.filePath || !link.isConnected) return;
      const resolved=resolveSpaceLink(doc.filePath,href);
      if(!resolved)return;
      const target=docs.current.find(other=>other.filePath&&spaceKey(other.filePath)===spaceKey(resolved.path));
      // A browser preview can only read an exact record already loaded by the user.
      if(!bridge&&(!target||target.unloaded||target.formatSource||target.structured))return;
      const liveText=target&&editorValue(target.id);
      const shown=target&&liveText!==undefined&&liveText!==target.content?{...target,draft:liveText}:target;
      const index = createSpaceIndex({
        entryPath: doc.filePath,
        authorityPath: authority.current(doc),
        source: editorValue(doc.id) ?? doc.draft ?? doc.content,
        documents: shown?[shown]:[],
        bridge,
      });
      try {
        const file = await index.read(doc.filePath, href, signal);
        if (
          signal.aborted ||
          !link.isConnected ||
          current !== link ||
          href !== link.getAttribute('href')
        )
          return;
        const rect = link.getBoundingClientRect();
        const above = rect.top > innerHeight * 0.56;
        set({
          file,
          link,
          owner: doc,
          targetId:target?.id,
          left: Math.max(10, Math.min(rect.left - 14, innerWidth - 390)),
          top: above ? rect.top - 8 : rect.bottom + 8,
          above,
        });
      } finally {
        index.dispose();
      }
    }
    const hover = (e: Event) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.ms-peek')) {
        clearTimeout(close);
        return;
      }
      const link = target.closest<HTMLAnchorElement>('a[href]');
      if (
        !link ||
        link.closest('[contenteditable=true],.cm-editor,dialog,[inert]') ||
        !link.closest('.reader-scroll') ||
        ('buttons' in e && e.buttons)
      )
        return;
      if (
        e.type === 'pointermove' &&
        (e as PointerEvent).pointerType === 'touch'
      )
        return;
      if (current === link) {
        clearTimeout(close);
        return;
      }
      if (e.type === 'focusin' && !link.matches(':focus-visible')) return;
      const id = link.closest<HTMLElement>('[data-link-document]')?.dataset
        .linkDocument;
      const owner = docs.current.find((d) => d.id === id);
      const href = link.getAttribute('href') ?? '';
      if (
        !owner?.filePath ||
        href.startsWith('#') ||
        owner.structured ||
        owner.formatSource ||
        !resolveSpaceLink(owner.filePath, href)
      )
        return;
      hide();
      current = link;
      open = window.setTimeout(() => {
        void read(link, owner, href).catch(() => {
          if (current === link) hide();
        });
      }, 220);
    };
    const leave = (event: Event) => {
      const t = event.target;
      if (
        !current ||
        !(t instanceof Element) ||
        (!current.contains(t) && !t.closest('.ms-peek'))
      )
        return;
      const next = (event as FocusEvent).relatedTarget;
      if (
        next instanceof Element &&
        (current.contains(next) || next.closest('.ms-peek'))
      )
        return;
      clearTimeout(close);
      close = window.setTimeout(hide, 170);
    };
    const cancel = (event: Event) => {
      if (
        !current ||
        (event.target instanceof Element && event.target.closest('.ms-peek'))
      )
        return;
      hide();
    };
    const key = (event: KeyboardEvent) => {
      if (!current || isCompositionKey(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        const origin=current;
        const within=document.activeElement?.closest('.ms-peek');
        hide();
        if(within&&origin.isConnected){
          origin.focus({preventScroll:true});
          hide();
        }
      } else if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        document.activeElement === current
      ) {
        const button =
          document.querySelector<HTMLButtonElement>('.ms-peek button');
        if (button) {
          event.preventDefault();
          button.focus();
        }
      }
    };
    for (const type of ['pointermove', 'focusin'])
      document.addEventListener(type, hover, true);
    for (const type of ['pointerout', 'focusout'])
      document.addEventListener(type, leave, true);
    for (const type of ['pointerdown', 'scroll', 'click'])
      document.addEventListener(type, cancel, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', hide);
    return () => {
      for (const type of ['pointermove', 'focusin'])
        document.removeEventListener(type, hover, true);
      for (const type of ['pointerout', 'focusout'])
        document.removeEventListener(type, leave, true);
      for (const type of ['pointerdown', 'scroll', 'click'])
        document.removeEventListener(type, cancel, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', hide);
      hide();
    };
  }, [bridge]);
  if (!peek || !peek.link.isConnected) return null;
  const { file, owner } = peek;
  const live = documents.find((d) => d.id === owner.id);
  if (
    !live ||
    live.draft !== owner.draft ||
    live.content !== owner.content ||
    live.filePath !== owner.filePath
  )
    return null;
  const target = documents.find(
    (d) => d.filePath && spaceKey(d.filePath) === spaceKey(file.path),
  );
  if(peek.targetId!==target?.id)return null;
  const currentDraft=target&&(editorValue(target.id)??target.draft);
  if(!file.error && (currentDraft!==undefined ? file.source!==currentDraft : file.draft||(!bridge&&target?.content!==file.source)))return null;
  const identity=target?.displayName||file.title||t('本地文档');
  const version=file.draft ? t('当前草稿') : bridge ? t('磁盘版本') : t('库中版本');
  const ordinaryTarget=spaceKey(file.path)!==spaceKey(owner.filePath??'');
  return (
    <aside
      aria-label={t('链接预览')}
      className="ms-peek"
      style={{
        top: peek.top,
        left: peek.left,
        maxHeight:Math.max(0,(peek.above?peek.top:innerHeight-peek.top)-8),
        transform: peek.above ? 'translateY(-100%)' : undefined,
      }}
    >
      <button
        type="button"
        onClick={(event) => {
          if (event.isTrusted && peek.link.isConnected) follow(peek.link);
          set(undefined);
        }}
      >
        <span>
          <strong>{identity}</strong>
          <small title={file.path}>{file.path}</small>
          <small>
            {file.error
              ? t('无法预览')
              : file.anchorState === 'missing' ||
                  file.anchorState === 'ambiguous'
                ? t('章节未确认 · 文档开头')
                : file.fragment
                  ? t('章节 · {title}', { title: file.anchorHeading||file.fragment })
                  : t('文档开头')}{!file.error&&' · '+version}
          </small>
        </span>
        <MaloIcon name="exit" size={16} />
        <span className="ms-excerpt">
          {file.error ? t(spaceError(file.error)) : excerpt(file)}
        </span>
      </button>
      {!file.error&&ordinaryTarget&&<button type="button" className="ms-peek-compare" onClick={event=>{
        if(event.isTrusted&&peek.link.isConnected)follow(peek.link,true);
        set(undefined);
      }}>{t('在旁边对照')}</button>}
    </aside>
  );
}
