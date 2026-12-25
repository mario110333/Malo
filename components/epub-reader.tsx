import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { MaloIcon } from './malo-icon';
import { HtmlReader } from './html-reader';
import { epubFragmentPosition, type EpubReadingBook, type EpubChapterReading } from '@/lib/epub-reading';
import type { HtmlReadingPosition, ReflowLink } from '@/lib/html-reader-content';
import { htmlReadingPosition } from '@/lib/html-reader-content';
import './epub-reader.css';
import { WorkspaceFindRange } from './workspace-find-range';

/** The host supplies its existing contents/navigation UI. This pane loads one
 * real chapter, with ordinary links and footnotes routed inside the same book. */
export function EpubReader({ book, chapterId, position, onPosition, onSelection, onChapterChange, onSession, onNavigate, reveal, bodyStyle, t = key => key }: {
  book: EpubReadingBook;
  chapterId?: string;
  position?: HtmlReadingPosition;
  onPosition?: (position: HtmlReadingPosition) => void;
  onSelection?: (selection: { from: number; to: number; quote: string } | null) => void;
  onChapterChange?: (path: string) => void;
  onSession?: (session: EpubChapterReading | null) => void;
  onNavigate?: (destination: ReflowLink) => void;
  reveal?: { chapterId: string; from: number; to: number; requestId: string | number };
  bodyStyle?: CSSProperties;
  t?: (key: string) => string;
}) {
  const [navigation, setNavigation] = useState<{ book: EpubReadingBook; inputChapter?: string; path: string; fragment: string; requestId: number; hit?: { from: number; to: number } }>();
  const chapterOptions = useMemo(() => {
    const titles = new Map<string, string>(), pending = [...book.navigation];
    for (let index = 0; index < pending.length; index++) { const item = pending[index]; if (!titles.has(item.path)) titles.set(item.path, item.title); pending.push(...item.children); }
    return book.chapters.map((chapter, index) => <option key={chapter.path} value={chapter.path}>{index + 1}. {titles.get(chapter.path) || chapter.path}</option>);
  }, [book]);
  const currentNavigation = navigation?.book === book && navigation.inputChapter === chapterId ? navigation : undefined;
  const selected = currentNavigation?.path ?? chapterId ?? position?.chapterId ?? book.chapters.find(chapter => chapter.linear)?.path ?? book.chapters[0]?.path ?? '';
  const [attempt,retry]=useState(0);
  const chapterIndex=useMemo(()=>book.chapters.findIndex(chapter=>chapter.path===selected),[book,selected]);
  const [loaded, setLoaded] = useState<{ book: EpubReadingBook; path: string; session?: EpubChapterReading; error?: string }>();
  const callbacks = useRef({ onPosition, onChapterChange, onSession, onNavigate });
  useEffect(() => { callbacks.current = { onPosition, onChapterChange, onSession, onNavigate }; }, [onPosition, onChapterChange, onSession, onNavigate]);
  useEffect(() => {
    const abort = new AbortController();
    void book.loadChapter(selected, { signal: abort.signal }).then(session => {
      if (!abort.signal.aborted) { setLoaded({ book, path: selected, session }); callbacks.current.onChapterChange?.(selected); }
    }, error => { if (!abort.signal.aborted) setLoaded({ book, path: selected, error: error instanceof Error ? error.message : '章节读取失败' }); });
    return () => abort.abort();
  }, [book, selected, attempt]);
  const current = loaded?.book === book && loaded.path === selected ? loaded : undefined;
  const session = current?.session;
  const navigate = (destination: ReflowLink, hit?: { from: number; to: number }) => { callbacks.current.onNavigate?.(destination); setNavigation(previous => ({ book, inputChapter: chapterId, path: destination.chapterId, fragment: destination.fragment, requestId: (previous?.requestId ?? 0) + 1, hit })); };
  const fragment = currentNavigation?.path === selected ? currentNavigation.fragment : '';
  const fragmentPosition = session && currentNavigation ? epubFragmentPosition(session, fragment) : undefined;
  const saved = session && position?.chapterId === selected ? position : undefined;
  const fragmentOffset = currentNavigation?.hit?.from ?? fragmentPosition?.utf16Offset, navigationRequest = currentNavigation?.requestId;
  const activeReveal = reveal?.chapterId === selected ? reveal : currentNavigation?.hit
    ? { ...currentNavigation.hit, requestId: 'range-' + currentNavigation.requestId }
    : fragmentPosition ? { from: fragmentPosition.utf16Offset, to: fragmentPosition.utf16Offset, requestId: currentNavigation!.requestId } : undefined;
  useEffect(() => {
    callbacks.current.onSession?.(session ?? null);
    return () => callbacks.current.onSession?.(null);
  }, [session]);
  useEffect(() => {
    if (!session) return;
    if (fragmentOffset !== undefined) callbacks.current.onPosition?.(htmlReadingPosition(session.content, book.source.byteVersion, fragmentOffset));
    else if (position?.chapterId !== selected) callbacks.current.onPosition?.(htmlReadingPosition(session.content, book.source.byteVersion, 0));
  }, [session, book, selected, position?.chapterId, fragmentOffset, navigationRequest]);
  return <section className="epub-reader reflow-reader-frame" aria-label={t('EPUB章节阅读')} style={{ height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
    <div className="epub-reader-navigation">
      <button type="button" aria-label={t('上一章')} disabled={chapterIndex<=0}
        onClick={()=>navigate({chapterId:book.chapters[chapterIndex-1].path,fragment:''})}><MaloIcon name="previousPage"/></button>
      <select aria-label={t('选择EPUB章节')} value={selected} onChange={event => navigate({ chapterId: event.target.value, fragment: '' })}>{chapterOptions}{session && session.chapter.spineIndex < 0 && <option value={selected}>{session.chapter.title || selected}</option>}</select>
      <button type="button" aria-label={t('下一章')} disabled={chapterIndex<0 || chapterIndex>=book.chapters.length-1}
        onClick={()=>navigate({chapterId:book.chapters[chapterIndex+1].path,fragment:''})}><MaloIcon name="nextPage"/></button>
      <WorkspaceFindRange input={{ book }} current={session?.chapter.spineIndex ?? 0} t={t}
        onReveal={hit => { if (hit.chapterId && hit.chapterId === book.chapters[hit.index]?.path) navigate({ chapterId: hit.chapterId, fragment: '' }, { from: hit.from, to: hit.to }); }} />
    </div>
    {current?.error ? <p className="html-reader-notice" role="alert">{t('章节读取失败')} · {t(current.error)}
        <button type="button" onClick={()=>{setLoaded(undefined);retry(n=>n+1);}}>{t('重试此章')}</button>
        {t('也可以在目录中选择其他章节。')}</p> : !session ? <output className="html-reader-notice">{t('正在读取章节…')}</output> : <>
      {!!session.resourceDiagnostics.length && <details className="html-reader-notice reflow-reader-notices"><summary>{t('章节资源 ·')} {t('{n} 项提示').replace('{n}', String(session.resourceDiagnostics.length))}</summary><ul>{session.resourceDiagnostics.map((item, index) => <li key={index}>{item.path}{t('：')}{t(item.reason)}</li>)}</ul></details>}
      {fragment && !fragmentPosition && <output className="html-reader-notice">{t('章节中的目标位置已失配，请重新定位。')}</output>}
      <div style={{ flex: 1, minHeight: 0 }}><HtmlReader t={t} session={session} position={saved} reveal={activeReveal} onNavigate={navigate} onPosition={onPosition} onSelection={onSelection} bodyStyle={bodyStyle} label={`${t('EPUB章节')} · ${session.chapter.title}`} diagnosticLabel={t('章节安全重排')} /></div>
    </>}
  </section>;
}
