import { useMemo, useState } from 'react';
import type { ReaderDocument as Doc } from '@/lib/documents';
import { documentMatchesQuery, documentSourceLabels } from '@/lib/document-source';
import { comparable } from '@/lib/workspace-session';
import type { WorkspaceViews } from '@/lib/workspace-views';
import { DialogFrame } from './dialog-frame';
import { Button } from './ui/button';
import { MaloIcon } from './malo-icon';

type Side = 'left' | 'right';
export function ComparisonPicker({ docs, views, current, side, previous, onSelect, onPick, onCancel, onResume, t }: {
  docs: Doc[]; views: WorkspaceViews; current: Doc; side: Side;
  previous?: { left: Doc; right: Doc };
  onSelect: (id:string, same:boolean) => Promise<boolean>;
  onPick: () => void;
  onCancel: () => void;
  onResume: () => void;
  t: (value:string) => string;
}) {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const shown = useMemo(() => {
    const open = new Set([...views.left.tabs, ...views.right?.tabs ?? []].map(tab => tab.place.id));
    const rows = docs.filter(doc => comparable(doc) && (!doc.libraryHidden || open.has(doc.id)) && doc.id !== current.id);
    const labels = documentSourceLabels(rows,t);
    const matching = rows.filter(doc => documentMatchesQuery(doc,query.trim()));
    return { labels, groups: [matching.filter(doc => open.has(doc.id)), matching.filter(doc => !open.has(doc.id))] };
  }, [current.id, docs, views, query, t]);
  async function choose(id: string, same = false) {
    if (busy) return;
    setBusy(true);
    try { if (await onSelect(id, same)) onCancel(); else setError(true); }
    finally { setBusy(false); }
  }
  const peer = views.right && (side === 'right' ? views.left : views.right);
  const shared = peer && docs.find(doc => doc.id === peer.tabs.find(tab => tab.viewId === peer.current)?.place.id) || current;
  const name = (doc: Doc) => doc.displayName || doc.name;
  const [limit,setLimit] = useState(60);
  return <DialogFrame className="malo-compare-picker" initialFocus="[type=search]"
    title={t(views.right ? side === 'left' ? '换入左栏' : '换入右栏' : '选择对照文档')}
    closeLabel={t('取消')} onClose={onCancel} busy={busy} actions={<>
      <Button variant="ghost" disabled={busy} onClick={onCancel}>{t('取消')}</Button>
      <Button disabled={busy} onClick={onPick}><MaloIcon name="open"/>{t('从磁盘打开')}</Button>
    </>}>
    <div className="malo-picker-source">{t(views.right ? '将替换' : '当前文档')} · {name(current)}</div>
    <input type="search" aria-label={t('搜索资料库')} placeholder={t('搜索资料库')} value={query}
      onChange={event => { setQuery(event.target.value); setLimit(60); }} />
    <div className="malo-picker-choices">
      {!query && <button disabled={busy} data-shared={shared.id} onClick={() => void choose(shared.id,true)}>{t('同稿双视图')}<small>{name(shared)}</small></button>}
      {previous && !query && !views.right && <button disabled={busy} onClick={onResume}>
        {t('恢复上次对照')}<small>{name(previous.left)}　/　{name(previous.right)}</small>
      </button>}
      {shown.groups.map((group,i) => group.length > 0 && <section key={i}>
        <h3>{t(i ? '资料库' : '已打开的标签')}</h3>
        {group.slice(0,limit).map(doc => <button key={doc.id} data-document={doc.id} type="button" disabled={busy} onClick={() => void choose(doc.id)}>
          <MaloIcon name="file" /><span>{name(doc)}</span><small>{shown.labels.get(doc.id)}</small>
        </button>)}
        {group.length > limit && <button onClick={() => setLimit(limit + 60)}>{t('显示更多')}</button>}
      </section>)}
      {!shown.groups.some(group => group.length) && <p>{t('没有其他可用文档，可从磁盘打开 Markdown 或 TXT。')}</p>}
    </div>
    {error && <p role="alert">{t('文档未打开，已保留当前阅读现场。')}</p>}
  </DialogFrame>;
}
