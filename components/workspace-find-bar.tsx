import { searchErrorLabel } from '@/lib/search-error-label';
import { isCompositionKey } from '@/lib/keyboard-composition';
import { expandReplacement, unquoteReplacement } from '@/lib/compact-search';
import { documentSourceLabel } from '@/lib/document-source';
import { ReplacementPreview } from './replacement-preview';
import { MaloIcon } from './malo-icon';
import {
  X,
  Check,
} from 'lucide-react';
import { FloatingPanel } from './floating-panel';
import { findChapter, FindSnippet } from './find-result-detail';
import { WorkspaceFindOptions } from './workspace-find-options';
import type { WorkspaceProps } from './workspace-find-types';
import type { WorkspaceFindSession } from '@/hooks/use-workspace-find-session';
import type { WorkspaceFindLibrary } from '@/hooks/use-workspace-find-library';
import type { WorkspaceFindSearch } from '@/hooks/use-workspace-find-search';
import type { WorkspaceFindNavigation } from '@/hooks/use-workspace-find-navigation';
import type { WorkspaceFindReturn } from '@/hooks/use-workspace-find-return';
import type { useWorkspaceFindInteractions } from '@/hooks/use-workspace-find-interactions';

function sourceReviewLabel(
  review: NonNullable<WorkspaceFindNavigation['review']>,
  docs: WorkspaceProps['docs'],
  t: WorkspaceProps['t'],
) {
  const doc = docs.find(item => item.id === review.documentId);
  const side = review.side === 'single' ? '' : t(review.side === 'right' ? '右栏' : '左栏');
  const name = doc?.displayName || doc?.name || t('未找到文档');
  const key = name.toLocaleLowerCase();
  const peers = doc ? docs.filter(item => (item.displayName || item.name).toLocaleLowerCase() === key) : [];
  const location = doc && peers.length > 1 ? documentSourceLabel(doc, peers, t) + ' / ' : '';
  return [side, location + name, t('仅修改源码草稿，可一次撤销。')].filter(Boolean).join(' · ');
}

export function WorkspaceFindBar({
  docs,
  currentId,
  compare,
  floating,
  t,
  state,
  libraryState,
  search,
  navigation,
  layout,
  sourceAvailable,
  originalAvailable,
  coverage,
  sourceLocked,
  readingReturn,
}: Pick<
  WorkspaceProps,
  'docs' | 'currentId' | 'compare' | 't'
> & {
  floating: boolean;
  state: WorkspaceFindSession;
  libraryState: WorkspaceFindLibrary;
  search: WorkspaceFindSearch;
  navigation: WorkspaceFindNavigation;
  layout: ReturnType<typeof useWorkspaceFindInteractions>;
  sourceAvailable: boolean;
  originalAvailable: boolean;
  coverage?: string;
  sourceLocked: boolean;
  readingReturn: WorkspaceFindReturn;
}) {
  const {
    expanded,
    side,
    menu,
    setMenu,
    scope,
    setScope,
    session,
    current,
    setCurrent,
    composing,
    setComposing,
    input,
    replacement,
    setReplacement,
    replaceStatus,
    notice,
    noticeRef,
    clearNotice,
    update,
    close,
  } = state;
  const { library, visibleResults, setVisibleResults, enterLibrary } =
    libraryState;
  const { object, query, whitespaceOnly, result, results, total } = search;
  const { currentOrdinal, navigate, replaceMatches, canReplace, replacementUnavailable, review } = navigation;
  const { barRoot, barContent } = layout;
  const replacementLockReason = sourceLocked ? t('文档已锁定，解锁后可替换') : replacementUnavailable;
  const count =
    !query || whitespaceOnly || composing
      ? ''
      : result.error
        ? '!'
        : result.pending || search.targetPending
          ? '…'
          : compare && scope === 'both' && !library
            ? `${t('左')} ${results.find((r) => r.id === search.leftKey)?.total ?? 0} · ${t('右')} ${results.find((r) => r.id === search.rightKey)?.total ?? 0}`
            : `${total ? (current ? currentOrdinal + 1 : 1) : 0}/${total}`;

  const toggleMenu = (next: typeof menu) =>
    setMenu((value) => (value === next ? null : next));
  function chooseSide(value: 'left' | 'right' | 'both') {
    setScope(value);
    setCurrent(null);
    setMenu(null);
  }

  return (
    <div
      ref={barRoot}
      className="compact-find"
      data-expanded={expanded}
      data-replace={canReplace}
      data-query-options={Object.values(session.options).some(Boolean)}
      data-target={side}
      data-floating={floating}
      hidden={!currentId || library}
    >
      {libraryState.canResume && <button className="find-icon find-return" aria-label={t('返回结果')} title={t('返回搜索结果')} onClick={libraryState.resumeLibrary}><MaloIcon name="results"/>{t('返回结果')}</button>}
      {readingReturn.hasOrigin && <button className="find-icon find-return" onClick={()=>void readingReturn.returnToReading(true)}><MaloIcon name="back"/>{t('回到查找前')}</button>}
      {readingReturn.available && <button className="find-icon find-return" aria-label={t('返回跳转前阅读处')} title={t('返回跳转前阅读处')} onClick={() => void readingReturn.returnToReading()}><MaloIcon name="backref"/></button>}
      <search
        ref={barContent}
        id="workspace-find-controls"
        className="compact-find-content"
        aria-label={t('搜索本文内容')}
        hidden={!expanded}
      >
        <div className="compact-find-field">
          <button
            id="workspace-find-scope"
            className="find-scope"
            aria-label={t('搜索范围')}
            aria-expanded={menu === 'scope'}
            onClick={() => toggleMenu('scope')}
          >
            <span>{!compare && object === 'body' && !originalAvailable && <span className="find-single-label">{t('本篇')} · </span>}
              {compare && scope !== 'both' && t(side === 'right' ? '右栏' : '左栏') + ' · '}
              {t(scope === 'both' ? '两篇' : object === 'original' ? '原件（当前页）' :
              object === 'body' && originalAvailable ? '校订稿' : object === 'source' ? '源码' : '正文')}</span>
          </button>
          <div className="compact-find-query">
            <MaloIcon name="find" />
            <input
              ref={input}
              aria-label={t('搜索本文内容')}
              value={session.query}
              placeholder={t('查找')}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onChange={(event) => update({ query: event.target.value })}
              onKeyDown={(event) => {
                if (isCompositionKey(event.nativeEvent)) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  navigate(event.shiftKey ? -1 : 1);
                }
              }}
            />
            <button
              className="find-icon find-clear"
              aria-label={t('清空查找')}
              disabled={!session.query}
              onClick={() => {
                update({ query: '' });
                input.current?.focus({ preventScroll: true });
              }}
            >
              <X />
            </button>
            <button
              id="workspace-find-count"
              title={t('搜索结果') + (count ? ' · ' + count : '')}
              className="find-count"
              data-dual={compare && scope === 'both'}
              aria-label={t('搜索结果')}
              aria-expanded={menu === 'results'}
              disabled={!total}
              onClick={() => toggleMenu('results')}
            >
              {count}
            </button>
          </div>
        </div>
        <button
          className="find-icon"
          aria-label={t('上一个结果')}
          disabled={!total}
          onClick={() => navigate(-1)}
        >
          <MaloIcon name="previousMatch" />
        </button>
        <button
          className="find-icon"
          aria-label={t('下一个结果')}
          disabled={!total}
          onClick={() => navigate(1)}
        >
          <MaloIcon name="nextMatch" />
        </button>
        <button
          className="find-icon find-results"
          aria-label={t('匹配结果列表')}
          aria-expanded={menu === 'results'}
          aria-controls="workspace-find-results-menu"
          title={t('匹配结果列表')}
          disabled={!total}
          onClick={() => toggleMenu('results')}
        >
          <MaloIcon name="results" />
        </button>
        {canReplace && (
          <button
            id="workspace-find-replace"
            className="find-replace-entry"
            aria-expanded={menu === 'replace'}
            disabled={!!replacementLockReason}
            title={replacementLockReason}
            onClick={() => toggleMenu('replace')}
          >
            {t('替换')}
          </button>
        )}
        <button
          id="workspace-find-options"
          className="find-icon"
          aria-label={t('搜索选项')}
          aria-expanded={menu === 'options'}
          onClick={() => toggleMenu('options')}
          onKeyDown={(event) => {
            if (isCompositionKey(event.nativeEvent)) return;
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setMenu('options');
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLButtonElement>(
                    '#workspace-find-options-menu [role=menuitemcheckbox]',
                  )
                  ?.focus(),
              );
            }
          }}
        >
          <MaloIcon name="findOptions" />
        </button>
        <button
          id="workspace-find-toggle"
          className="find-icon"
          aria-label={t('关闭查找')}
          onClick={close}
        >
          <MaloIcon name="closeFind" />
        </button>
        {(result.error || notice || whitespaceOnly) && (
          <output
            ref={noticeRef}
            className="find-status"
            role={result.error ? 'alert' : 'status'}
          >
            {result.error
              ? searchErrorLabel(result.error, t)
              : whitespaceOnly
                ? t('仅空白查询请使用源码查找')
                : notice}
            {result.error && (
              <button onClick={result.retry}>{t('重试')}</button>
            )}
            {notice && !result.error && !whitespaceOnly && (
              <button aria-label={t('关闭提示')} onClick={clearNotice}>
                <X />
              </button>
            )}
          </output>
        )}
        {expanded && coverage && <output className="find-object-coverage" aria-live="polite">{coverage}</output>}
      </search>
      <FloatingPanel
        dismissOnInteractOutside
        id="workspace-find-scope-menu"
        open={menu === 'scope'}
        onClose={() => setMenu(null)}
        title={t('搜索范围')}
        hideHeader
        closeLabel={t('关闭')}
        anchorId="workspace-find-scope"
        width={220}
        modalBelow={0}
        className="find-menu"
      >
        <div className="find-menu-label">{t('搜索范围')}</div>
        {compare ? (
          (['left', 'right', 'both'] as const).map((value) => (
            <button
              key={value}
              onClick={() => chooseSide(value)}
            >
              <span>
                {t(
                  value === 'left'
                    ? '左侧文档'
                    : value === 'right'
                      ? '右侧文档'
                      : '两篇文档',
                )}
              </span>
              {scope === value && <Check />}
            </button>
          ))
        ) : (
          <button
            onClick={() => {
              setScope('focused');
              setMenu(null);
            }}
          >
            {t('本文')}
            <Check />
          </button>
        )}
        {sourceAvailable && (
          <>
            <hr />
            <button
              onClick={() => {
                update({ object: 'source' });
                setMenu(null);
              }}
            >
              {t('源码')}
              {object === 'source' && <Check />}
            </button>
            <button
              onClick={() => {
                update({ object: 'body' });
                setMenu(null);
              }}
            >
              {t('正文')}
              {object === 'body' && <Check />}
            </button>
          </>
        )}
        {originalAvailable && <>
          <hr />
          {(['body', 'original'] as const).map(value => <button key={value} onClick={() => { update({ object: value }); setMenu(null); }}>{t(value === 'body' ? '校订稿' : '原件（当前页）')}{object === value && <Check />}</button>)}
        </>}
        <hr />
        <button aria-label={t('资料库内容')} onClick={()=>enterLibrary()}>
          {t('资料库内容')}
          <small>{t('独立搜索')}</small>
        </button>
      </FloatingPanel>
      {!library && (
        <WorkspaceFindOptions
          anchor="workspace-find-options"
          attached={floating ? barContent : undefined}
          rules={session.options}
          change={(value) => update({ options: value })}
          source={object === 'source'}
          open={menu === 'options'}
          onClose={() => setMenu(null)}
          t={t}
        />
      )}
      <FloatingPanel
        dismissOnInteractOutside
        id="workspace-find-results-menu"
        open={menu === 'results' && !library}
        onClose={() => setMenu(null)}
        title={t('搜索结果')}
        hideHeader
        closeLabel={t('关闭')}
        anchorId="workspace-find-count"
        scopeRef={floating ? barContent : undefined}
        placement={floating ? 'attached' : undefined}
        width={415}
        maxHeight={floating ? 126 : 440}
        modalBelow={0}
        className="find-menu find-context-results"
      >
        {results.map((item) => (
          <section key={item.id} data-grouped={results.length > 1}>
            <div className="find-result-group">
              {docs.find((doc) => doc.id === item.documentId)?.name}
              <span>{item.total}</span>
            </div>
            {item.matches
              .slice(0, Math.max(80, visibleResults))
              .map((match, index) => (
                <button
                  key={index}
                  title={findChapter(item, match) ?? t('第 {n} 行').replace('{n}', String(match.line))}
                  aria-current={
                    current?.id === item.id && current.index === index
                      ? 'true'
                      : undefined
                  }
                  onClick={() => navigate(1, { id: item.id, index })}
                >
                  <small>
                    {String(index + 1).padStart(2,'0')}
                  </small>
                  <FindSnippet item={item} match={match} inline />
                </button>
              ))}
            {item.total > Math.max(80, visibleResults) && (
              <button
                className="find-load-more"
                onClick={() =>
                  setVisibleResults((value) => Math.max(80, value) + 80)
                }
              >
                {t('显示更多结果')}
              </button>
            )}
          </section>
        ))}
      </FloatingPanel>
      <FloatingPanel
        dismissOnInteractOutside
        id="workspace-find-replace-menu"
        open={menu === 'replace' && canReplace}
        onClose={() => setMenu(null)}
        title={t('替换')}
        hideHeader
        closeLabel={t('关闭')}
        anchorId="workspace-find-replace"
        width={520}
        modalBelow={0}
        className="find-menu find-replace-menu"
      >
        <div className="find-replace-head">
          <strong>{t(object === 'body' ? '替换 · 当前校订稿' : '替换 · 当前源码')}</strong>
          <span>
            {t('同一文档')} · {total} {t('处匹配')}
          </span>
        </div>
        <label>
          {t('替换为')}
          <input
            aria-label={t('替换为')}
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (
                !isCompositionKey(event.nativeEvent) &&
                (event.ctrlKey || event.metaKey) &&
                event.key === 'Enter'
              ) {
                event.preventDefault();
                replaceMatches(false, event.shiftKey);
              }
            }}
          />
        </label>
        <div className="replace-actions">
          <span>{t(object === 'body' ? '预览并确认后修改校订稿' : '仅修改源码草稿')}</span>
          {[false, true].map((all) => (
            <button
              key={String(all)}
              disabled={!!replacementLockReason || !total || result.pending}
              title={
                replacementLockReason
                  ? replacementLockReason
                  : !all
                    ? t('替换当前：Ctrl+Enter；替换并下一项：Ctrl+Shift+Enter')
                    : undefined
              }
              onClick={(event) => replaceMatches(all, !all && event.shiftKey)}
            >
              {t(all ? '全部替换' : '替换当前')}
            </button>
          ))}
        </div>
        <output aria-live="polite">
          {replacementLockReason || replaceStatus}
        </output>
      </FloatingPanel>
      {review&&<ReplacementPreview title={t('确认替换源码')} t={t} count={review.matches.length}
        description={sourceReviewLabel(review, docs, t)}
        reason={sourceLocked?t('文档已锁定，解锁后可替换'):navigation.expired?t('内容已更新，请重新查找后替换。'):''}
        onClose={navigation.cancelReplacement} onApply={navigation.confirmReplacement}
        read={index=>{
          const match=review.matches[index];
          return {label:t('第 {n} 行').replace('{n}', String(match.line)),value:review.text,from:match.from,to:match.to,
            insert:review.regexp?expandReplacement(match,review.replacement):unquoteReplacement(review.replacement)};
        }}/>}
    </div>
  );
}
