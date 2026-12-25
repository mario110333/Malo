import { searchErrorLabel } from '@/lib/search-error-label';
import { isCompositionKey } from '@/lib/keyboard-composition';
import { MaloIcon } from './malo-icon';
import { useLayoutEffect, useMemo, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  Check,
} from 'lucide-react';
import { FloatingPanel } from './floating-panel';
import { DialogFrame } from './dialog-frame';
import { findChapter, FindSnippet } from './find-result-detail';
import { WorkspaceFindOptions } from './workspace-find-options';
import type { WorkspaceProps } from './workspace-find-types';
import type { WorkspaceFindSession } from '@/hooks/use-workspace-find-session';
import type { WorkspaceFindLibrary } from '@/hooks/use-workspace-find-library';
import type { WorkspaceFindSearch } from '@/hooks/use-workspace-find-search';
import './workspace-find-range.css';
import { uncoveredBody } from '@/lib/original-page-coverage';

export function WorkspaceFindLibraryPanel({
  docs,
  folders,
  t,
  state,
  libraryState,
  search,
}: Pick<WorkspaceProps, 'docs' | 'folders' | 't'> & {
  state: WorkspaceFindSession;
  libraryState: WorkspaceFindLibrary;
  search: WorkspaceFindSearch;
}) {
  const { menu, setMenu, libraryInput, composing, setComposing } = state;
  const {
    library,
    libraryQuery,
    setLibraryQuery,
    libraryOptions,
    setLibraryOptions,
    libraryObject,
    setLibraryObject,
    folder,
    setFolder,
    favorites,
    setFavorites,
    sort,
    setSort,
    libraryLoading,
    libraryInitial,
    libraryFailures,
    failedIds,
    changed,
    needsBody,
    visibleResults,
    setVisibleResults,
    leaveLibrary,
    openLibraryResult,
    cancelRead,
    retryRead,
  } = libraryState;
  const { query, whitespaceOnly, result, total, libraryResults, omitted, bodyCount,partial } = search;
  const { resultsRef, restoreResults } = libraryState;
  useLayoutEffect(() => {
    if (!library || libraryLoading || result.pending) return;
    restoreResults();
  }, [library, libraryLoading, result.pending, libraryResults, restoreResults]);

  const toggleMenu = (next: typeof menu) =>
    setMenu((value) => (value === next ? null : next));

  const libraryKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (isCompositionKey(event.nativeEvent)) return;
    const root = event.currentTarget.closest('.library-content-search');
    const buttons = Array.from(
      root?.querySelectorAll<HTMLButtonElement>('[data-library-result]') ?? [],
    );
    if (!buttons.length) return;
    if (event.key === 'Enter' && event.target === libraryInput.current) {
      event.preventDefault();
      buttons[0].click();
      return;
    }
    if (
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) ||
      (event.target === libraryInput.current &&
        (event.key === 'Home' || event.key === 'End'))
    )
      return;
    event.preventDefault();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : at < 0
            ? event.key === 'ArrowDown'
              ? 0
              : buttons.length - 1
            : (at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) %
              buttons.length
    ]?.focus({ preventScroll: true });
    (document.activeElement as HTMLElement)?.scrollIntoView({
      block: 'nearest',
      behavior: 'instant',
    });
  };
  const byId=useMemo(()=>new Map(docs.map(doc=>[doc.id,doc])),[docs]);
  const scopeTotal=libraryState.filtered.length;
  const counted=needsBody&&!whitespaceOnly&&!result.pending&&!result.error&&!composing;
  const counts=<>{t('已查正文')} {bodyCount} · {t('部分')} {partial.length} · {t('未查正文')} {omitted.length} · {t('共')} {scopeTotal}</>;
  const remaining = !needsBody ? 0 : libraryState.filtered.filter(doc => doc.unloaded).length;
  const structured = libraryState.filtered.filter(doc => doc.structured);
  const noDraftText = omitted.filter(doc => doc.reason === 'draft').length;

  return (
    library && (
      <DialogFrame
        actions={null}
        initialFocus=".library-find-field input"
        title={
          <>
            <MaloIcon name="find"/>
            {t('资料库内容搜索')}
          </>
        }
        headerActions={
          <button className="library-find-return" onClick={leaveLibrary}>
            <MaloIcon name="back"/>
            {t('返回本文')}
          </button>
        }
        closeLabel={t('关闭搜索')}
        onClose={leaveLibrary}
        className="library-content-search"
      >
        <div className="library-find-row">
          <div className="library-find-field">
            <MaloIcon name="find"/>
            <input
              ref={libraryInput}
              aria-label={t('搜索资料库内容')}
              value={libraryQuery}
              onChange={(event) => {
                setLibraryQuery(event.target.value);
                setVisibleResults(40);
              }}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onKeyDown={libraryKeys}
              placeholder={t('搜索资料库内容')}
            />
            <button
              id="library-find-object"
              className="library-find-object"
              aria-label={t('搜索对象')}
              aria-expanded={menu === 'object'}
              onClick={() => toggleMenu('object')}
            >
              {t(
                libraryObject === 'both'
                  ? '正文与文件名'
                  : libraryObject === 'filename'
                    ? '文件名'
                    : '正文',
              )}
              <ChevronDown />
            </button>
          </div>
          <button
            id="library-find-options"
            className="find-icon"
            aria-label={t('搜索选项')}
            aria-expanded={menu === 'options'}
            onClick={() => toggleMenu('options')}
          >
            <MaloIcon name="findOptions"/>
          </button>
        </div>
        <FloatingPanel
          dismissOnInteractOutside
          id="library-find-object-menu"
          open={menu === 'object'}
          onClose={() => setMenu(null)}
          title={t('搜索对象')}
          hideHeader
          closeLabel={t('关闭')}
          anchorId="library-find-object"
          width={220}
          modalBelow={0}
          className="find-menu"
        >
          <div role="menu">
            {(['body', 'filename', 'both'] as const).map((value) => (
              <button
                key={value}
                role="menuitemradio"
                aria-checked={libraryObject === value}
                onClick={() => {
                  setLibraryObject(value);
                  setMenu(null);
                  setVisibleResults(40);
                }}
              >
                <span>
                  {t(
                    value === 'both'
                      ? '正文与文件名'
                      : value === 'filename'
                        ? '文件名'
                        : '正文',
                  )}
                </span>
                <span className="find-option-tick">
                  {libraryObject === value && <Check />}
                </span>
              </button>
            ))}
          </div>
        </FloatingPanel>
        <div className="library-find-filters">
          <select
            aria-label={t('文件夹')}
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
          >
            <option value="">{t('全部文件夹')}</option>
            {folders.map((item) => (
              <option key={item.id} value={'folder:' + item.id}>
                {item.name}
              </option>
            ))}
            {Array.from(
              new Set(
                docs
                  .map((doc) =>
                    (doc.filePath ?? '')
                      .replace(/\\/g, '/')
                      .replace(/\/[^/]+$/, ''),
                  )
                  .filter(Boolean),
              ),
            ).map((path) => (
              <option key={path} value={'path:' + path}>
                {path}
              </option>
            ))}
          </select>
          <button
            aria-pressed={favorites}
            onClick={() => setFavorites((value) => !value)}
          >
            {t('仅收藏')}
          </button>
          <select
            aria-label={t('排序方式')}
            value={sort}
            onChange={(event) => setSort(event.target.value)}
          >
            <option value="recent">{t('按最近使用')}</option>
            <option value="name">{t('文件名')}</option>
            <option value="relevance">{t('按相关度')}</option>
          </select>
          <output>
            {query && !whitespaceOnly && !composing
              ? result.pending || libraryLoading
                ? t('正在搜索…')
                : libraryResults.length +
                  ' ' +
                  t('篇文档') +
                  ' · ' +
                  total +
                  ' ' +
                  t('处匹配')
              : ''}
          </output>
        </div>
        {
          <WorkspaceFindOptions
            anchor="library-find-options"
            rules={libraryOptions}
            change={setLibraryOptions}
            source={false}
            open={menu === 'options'}
            onClose={() => setMenu(null)}
            t={t}
          />
        }
        <div className="library-find-results" ref={resultsRef}>
          {changed&&<output className="library-read-status">{t('原稿已变化，已按最新内容重查，请重新选择结果。')}</output>}
          {counted&&!omitted.length&&!partial.length&&<div className="library-coverage">{counts}</div>}
          {needsBody&&!!(omitted.length||partial.length) && (
            <details className="library-find-omissions" open={omitted.length <= 4}>
              <summary>{counted?counts:t('正在核对搜索范围…')}</summary>
              {partial.slice(0,visibleResults).map(doc=><div key={doc.id}>
                <span title={byId.get(doc.id)?.filePath}>{doc.name} · {t('仅查校订稿，未查原页')}</span>
              </div>)}
              {omitted.slice(0, visibleResults).map(doc => <div key={doc.id}>
                <span>{doc.name} · {t(doc.reason === 'epub' ? 'EPUB 按章读取' : doc.reason === 'draft' ? '尚无校订稿文字'
                  : doc.reason === 'missing' || failedIds.includes(doc.id) ? '读取失败' : '尚未读取')}</span>
                {doc.reason === 'epub' && <button data-library-omission={doc.id} aria-label={t('打开并按章查找') + ' · ' + doc.name}
                  onClick={() => void openLibraryResult({ id: doc.id, documentId: doc.id, object: 'epub' }, 0)}>{t('打开并按章查找')}</button>}
              </div>)}
              {Math.max(omitted.length,partial.length) > visibleResults && <button onClick={() => setVisibleResults(value => value + 40)}>{t('加载更多')}</button>}
            </details>
          )}
          {needsBody && structured.length > 0 && <output className="library-read-status">
            {t('校订资料仅搜索当前稿；原件需在资料内按页搜索。')}
            {noDraftText > 0 && ` ${noDraftText} ${t('份校订资料尚无可搜索稿件文字，未覆盖')}`}
          </output>}
          {libraryLoading && (
            <output className="library-read-status">
              {t('正在读取本地文档…')} {Math.max(0, libraryInitial - remaining)}
              /{libraryInitial}
              <button onClick={cancelRead}>{t('取消读取')}</button>
            </output>
          )}
          {!libraryLoading && remaining > 0 && (
            <output className="library-read-status">
              {remaining} {t('篇尚未读取，结果不完整')}
              <button onClick={retryRead}>{t('重试')}</button>
            </output>
          )}
          {libraryObject !== 'filename' && !!libraryFailures.length && (
            <output className="library-read-failure">
              {t('部分文档读取失败，搜索结果可能不完整。')}
              <span title={libraryFailures.join('\n')}>
                {libraryFailures.length}
              </span>
            </output>
          )}
          {result.error && (
            <p role="alert">
              {searchErrorLabel(result.error, t)}{' '}
              <button onClick={result.retry}>{t('重试')}</button>
            </p>
          )}
          {whitespaceOnly && (
            <p className="find-empty">{t('仅空白查询请使用源码查找')}</p>
          )}
          {query &&
            !whitespaceOnly &&
            !result.pending &&
            !libraryLoading &&
            !total &&
            !result.error && (
              <p className="find-empty">
                {omitted.length
                  ? t('已读取文档暂无匹配，仍有文档未读取')
                  : t('没有匹配结果')}
              </p>
            )}
          {libraryResults.map((group) => {
            const doc = byId.get(group.documentId);
            if(!doc)return null;
            return (
              <section key={group.documentId}>
                <h3>
                  <MaloIcon name="file"/>
                  {doc?.name}
                  <span>
                    <small>{t(libraryObject==='filename'?'文件名':doc.structured?'校订稿':doc.formatSource?'只读原件':doc.draft!==undefined?'草稿':doc.filePath?'磁盘版本':'库中版本')}</small>
                    {group.total}
                  </span>
                </h3>
                <p className="library-result-path">
                  {doc?.filePath ??
                    folders.find((item) => item.id === doc?.folderId)?.name ??
                    t('资料库')}
                </p>
                {doc?.recognition && <p className="library-result-path">
                  {new Set(doc.recognition.accepted.filter(page => page.state === 'complete' && !page.region && !uncoveredBody(page)).map(page => page.pageIndex)).size}/{doc.recognition.spec.pageCount} {t('页已有完整识别稿；其余原页未覆盖')}
                </p>}
                {group.items.map((item) => (
                  <div className="library-result-items" key={item.id}>
                    {item.matches
                      .slice(0, visibleResults)
                      .map((match, index) => (
                        <button
                          data-library-result={`${item.id}:${index}`}
                          key={index}
                          onKeyDown={libraryKeys}
                          onClick={() => void openLibraryResult(item, index)}
                        >
                          <small>
                            {item.object === 'filename'
                              ? t('文件名')
                              : (findChapter(item, match) ??
                                t('第 {n} 行').replace('{n}', String(match.line)))}
                          </small>
                          <FindSnippet item={item} match={match} />
                        </button>
                      ))}
                    {item.total > visibleResults && (
                      <button
                        className="find-load-more"
                        onClick={() => setVisibleResults((value) => value + 40)}
                      >
                        {t('显示更多结果')}
                      </button>
                    )}
                  </div>
                ))}
              </section>
            );
          })}
        </div>
        <div className="library-find-bottom">
          <span>{t('搜索资料库内可解析的文字内容')}</span>
          <span>{t('↑ ↓ 选择　Enter 打开')}</span>
        </div>
      </DialogFrame>
    )
  );
}
