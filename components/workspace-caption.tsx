import { beginDocumentDrag, documentDragClickSuppressed, endDocumentDrag } from '@/lib/document-drag';
import { isCompositionKey } from '@/lib/keyboard-composition';
import { isNativeEntranceCovered } from '@/lib/startup-feedback';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ReaderDocument as Doc } from '@/lib/documents';
import { useTabMovement } from '@/hooks/use-tab-movement';
import { documentSourceLabels } from '@/lib/document-source';
import { documentHasDraft } from '@/lib/library-structured';
import type { Trail } from '@/lib/reading-trail';
import { sameTabTarget, tabRowBudget, tabTargetAt } from '@/lib/workspace-geometry';
import type { WorkspaceGroup, WorkspaceView, WorkspaceViews } from '@/lib/workspace-views';
import { MaloIcon } from './malo-icon';
import { OperationHint } from './operation-hint';
import { CaptionChoices } from './caption-choices';
import { ActionMenu, MenuItem } from './workspace-controls';

type Text = (key: string, values?: Record<string, string | number>) => string;
type Actions = {
  temporaryReading?:boolean;
  t: Text;
  onChoose: (view: WorkspaceView, side: 'left' | 'right' | 'single') => void;
  onClose: (view: WorkspaceView) => void;
  onMove: (viewId: string, before?: string) => void;
};
type Tab = { view: WorkspaceView; doc: Doc; label: string; detail: string; source: string; dirty: boolean };
type GroupProps = Actions & {
  group: WorkspaceGroup;
  side: 'left' | 'right' | 'single';
  focused: boolean;
  items: Tab[];
};

function AccessArrows({ t, trail, documents, onGo, title, source }: {
  title: string; source: (doc: Doc) => string;
  t: Text; trail: Trail; documents: ReadonlyMap<string, Doc>; onGo: (index: number) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const timer = useRef(0);
  const long = useRef(false);
  const anchor = useRef<HTMLElement | null>(null);
  const { at, visits } = trail;
  function openHistory(target?: HTMLElement) {
    const nav = ref.current;
    if (!nav) return;
    clearTimeout(timer.current);
    anchor.current = target ?? nav.querySelector(':scope > button');
    if (nav.querySelector(':popover-open')) return;
    nav.querySelector<HTMLElement>('.access-log>button')?.click();
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !isCompositionKey(event) &&
          !event.defaultPrevented && event.key === 'ArrowDown' &&
          !(event.target as HTMLElement)?.closest?.('input,textarea,select,[role=combobox],[role=menu],[contenteditable],.cm-editor') &&
          !document.querySelector('dialog:modal,:popover-open')) {
        event.preventDefault();
        openHistory(event.target instanceof HTMLElement && event.target !== document.body ? event.target : undefined);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => { clearTimeout(timer.current); window.removeEventListener('keydown', shortcut); };
  }, []);
  return <nav ref={ref} className="malo-access" aria-label={title}>
    {([-1, 1] as const).map(delta => {
      const entry = visits[at + delta];
      const label = t(delta < 0 ? '后退' : '前进');
      return <button type="button" key={delta} aria-label={label} aria-disabled={!entry}
        title={label + (delta < 0 ? '  Alt+←' : '  Alt+→') + (entry ? ' · ' + (documents.get(entry.id)?.name ?? '') : '')}
        onPointerDown={event => {
          if (event.button !== 0) return;
          long.current = false;
          clearTimeout(timer.current);
          const button = event.currentTarget;
          timer.current = window.setTimeout(() => { long.current = true; openHistory(button); }, 430);
        }}
        onContextMenu={event=>{event.preventDefault();openHistory(event.currentTarget);}}
        onPointerUp={() => clearTimeout(timer.current)}
        onPointerLeave={() => clearTimeout(timer.current)}
        onPointerCancel={() => clearTimeout(timer.current)}
        onKeyDown={event => {
          if (isCompositionKey(event.nativeEvent)) return;
          if (event.key === 'ArrowDown' || event.key === 'ContextMenu') {
            event.preventDefault();
            openHistory(event.currentTarget);
          }
        }}
        onClick={event => {
          if (entry && (!event.detail || !long.current)) onGo(at + delta);
          long.current = false;
        }}><MaloIcon name={delta < 0 ? 'back' : 'forward'} /></button>;
    })}
    <ActionMenu className="access-log caption-list" label={title} icon={<MaloIcon name="history" />}
      displayLabel="" chevron={false} focusCurrent gap={2}
      onOpen={() => {
        if (ref.current?.querySelector<HTMLElement>('.access-log>button') === document.activeElement)
          anchor.current = null;
      }}
      returnFocus={()=>anchor.current}>
      <CaptionChoices title={title} count={visits.length} close={t('关闭')}>{()=>visits.map((visit, index) => {
        const doc = documents.get(visit.id);
        const line = visit.link?.text ?? visit.paragraph?.current?.replace(/^[^:]+:/, '') ?? visit.anchor?.quote;
        const place = [doc && source(doc), line].filter(Boolean).join('　·　');
        return <MenuItem key={index} disabled={!doc} aria-current={index === at ? 'location' : undefined}
          checked={index === at} onClick={() => onGo(index)}>
          <small className="visit-index">{index+1}</small>
          <span className="caption-choice-name">{doc?.displayName || doc?.name || t('未找到文档')}
            <small>{place}</small>
          </span>
          {index>at && <small>{t('前进')}</small>}
        </MenuItem>;
      })}</CaptionChoices>
    </ActionMenu>
  </nav>;
}

type Fit = {
  start: number;
  sizes: number[];
  tight: boolean;
  high: boolean[];
  full: boolean;
  currentFull?: boolean;
  packed?: boolean;
};

function measureTabs(items: Tab[], font: string) {
  const context = document.createElement('canvas').getContext('2d');
  if (context) context.font = font;
  const measure = (value: string) => Math.ceil(context?.measureText(value).width ?? value.length * 15);
  return items.map(item => {
    const lock = item.doc.locked ? 20 : 0;
    const detail = measure(item.detail);
    return { full:detail + lock, short:measure(item.label) + lock, packed:detail + lock + 3 };
  });
}

function fitGroup(text: ReturnType<typeof measureTabs>, active: number, width: number, close: number, single: boolean, inlineLimit: number): Fit {
  // If the text and close cells fit, preserve extensions and generous space.
  const limit = single ? 230 : 176;
  const content = text.map(item => ({content:Math.min(item.full,limit)+15,tail:0}));
  // At the 49 px caption height a raised 28 px close target would push the
  // name into its underline. Keep the full current tab and admit neighbors
  // only with inline close targets, leaving the rest in the same list.
  if (inlineLimit && text.length) {
    const sizes = content.map(item => item.content + close);
    let start = active, end = active + 1, remaining = width - sizes[active];
    if (remaining >= 0) {
      while (end < sizes.length && end-start < inlineLimit && remaining >= sizes[end]) remaining -= sizes[end++];
      while (start > 0 && end-start < inlineLimit && remaining >= sizes[start-1]) remaining -= sizes[--start];
      return { start, sizes:sizes.slice(start,end), tight:false, high:[], full:true };
    }
  }
  // At the medium split size keep the current filename intact first. When
  // all tabs share .md, the other names fit in the upper-close layout. The
  // decision depends only on the group, never on the presence of a task.
  if (!single && close===28 && text.length>1 && text.every(item=>item.short<item.full) &&
      !tabRowBudget(width,3*close,content,close).fits) {
    const sizes=text.map((item,i)=> i===active
      ? Math.min(item.full,limit)+close+15
      : Math.min(item.short,limit)+12);
    if (sizes.reduce((sum,value)=>sum+value,0)+close<=width) return {
      start:0,sizes,tight:true,high:sizes.map((_,i)=>i!==active),full:false,currentFull:true,
    };
  }
  if (tabRowBudget(width,0,content,close).fits) return {
    start:0, sizes:content.map(item=>item.content+close),tight:false,high:[],full:true,
  };
  // At the smallest split preserve a complete active filename when even
  // one more short name would cost its suffix and inline close target.
  const current = text[active];
  if (!single && current && width < 6*close && current.full > current.short &&
      current.full + 8 <= width && text.every((item,i) => i === active || current.full + item.short + 16 > width)) {
    const raised = current.full + close + 8 > width;
    const packed = raised && close === 28 && current.packed + close <= width;
    return { start:active, sizes:[width], tight:true, high:[raised && !packed], full:true, packed };
  }
  // Tight groups share a suffix. Never overlay a close target on a name or
  // move the label on hover. In short cells the free *upper* band of the
  // same column holds the close target. All actions remain in the list.
  const sizes: number[] = [];
  let total = 0, start = 0;
  for (const [index,item] of text.entries()) {
    const n = Math.min(item.short,limit) + 8;
    if (index > active && total + n > width) break;
    sizes.push(n);
    total += n;
    while (total > width && start < Math.min(index,active)) {
      total -= sizes.shift()!;
      start++;
    }
  }
  if (total > width) return { start:active,sizes:[Math.max(0,width)],tight:true,high:[true],full:false };
  const high = sizes.map(() => true);
  let free = width - total;
  for (const i of new Set([active-start,...sizes.keys()])) {
    if (free < close) break;
    sizes[i] += close;
    high[i] = false;
    free -= close;
  }
  // Allow room to grab the title bar once each visible name has space.
  const pad = Math.min(5,Math.floor(Math.max(0,free-12)/sizes.length));
  return { start,sizes:sizes.map((value,index)=>value+(high[index]?pad:Math.max(0,pad-3))),tight:true,high,full:false };
}

function TabGroup({ group, items, side, focused, temporaryReading, onMove, onClose, onChoose, t }: GroupProps) {
  const strip = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<{
    membership: string; metrics: ReturnType<typeof measureTabs>; space: number; close: number; limit: number;
  }>();
  const [moving, setMoving] = useState('');
  const [before, setBefore] = useState<string>();
  const { keyboardTarget, relocate } = useTabMovement(strip, group.current, onMove);
  const down = useRef<ReturnType<typeof tabTargetAt>>(null);
  const active = Math.max(0, items.findIndex(tab => tab.view.viewId === group.current));
  const closeName=(view:WorkspaceView,detail:string)=>
    t(temporaryReading && focused && view.viewId===group.current ? '关闭阅读，回到空间' : '关闭标签')+' · '+detail;
  const membership = JSON.stringify(items.map(item => [item.label,item.detail, !!item.doc.locked]));
  const dirty = items.map(item => item.dirty ? '1' : '0').join('');
  // The first keystroke changes the dot, not the font or strip. Reading
  // geometry here would force layout of the entire newly mounted editor.
  const fit = useMemo(() => {
    if (!geometry || geometry.membership !== membership) return;
    const {metrics, space, close, limit} = geometry;
    const widths = metrics.map((item, i) => dirty[i] !== '1' ? item : {
      full:item.full + 12, short:item.short + 12, packed:item.packed + 9,
    });
    return fitGroup(widths,active,space,close,side === 'single',limit);
  }, [geometry, membership, dirty, active, side]);
  const latest = useRef(items);
  useLayoutEffect(() => { latest.current = items; });
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const group = element.parentElement!;
    let last = -1, lastLimit = -1, lastClose = -1, live = true, type = '', metrics: ReturnType<typeof measureTabs> = [];
    function measure() {
      if (!live || !element) return;
      const style = getComputedStyle(element);
      const font = '550 ' + style.fontSize + ' ' + style.fontFamily;
      const frame = getComputedStyle(group);
      const close = parseFloat(frame.getPropertyValue('--hit'));
      const column = group.getBoundingClientRect().width - parseFloat(frame.paddingRight);
      const space = Math.max(0,Math.floor(column - parseFloat(frame.paddingLeft) - close));
      const limit = parseFloat(frame.getPropertyValue('--cap')) >= 50 || side === 'single' ? 0 :
        side === 'right' ? (column < 315 ? 1 : 2) : (column < 337 ? 1 : column < 468 ? 2 : 3);
      if (space === last && type === font && limit === lastLimit && close === lastClose) return;
      lastClose = close;
      lastLimit = limit;
      last = space;
      if (type !== font) {
        type = font;
        metrics = measureTabs(latest.current, font);
      }
      setGeometry({membership, metrics, space, close, limit});
    }
    // Even reading document.fonts.ready forces layout of the new reader.
    // Under the native cover wait for the first completed layout instead.
    let watchingFonts = false;
    function measureAndWatch() {
      if (!live) return;
      measure();
      if (watchingFonts) return;
      watchingFonts = true;
      void document.fonts.ready.then(() => { type = ''; measure(); });
    }
    if (!isNativeEntranceCovered()) measureAndWatch();
    const observer = new ResizeObserver(measureAndWatch);
    observer.observe(group);
    return () => { live = false; observer.disconnect(); };
  }, [membership, side]);
  const first = fit?.start ?? 0;
  const displayed = items.slice(first, first + (fit?.sizes.length ?? items.length));
  const hiddenDirty = items.some(tab => tab.dirty && !displayed.includes(tab));
  const label = t(side === 'single' ? '全部标签' : side === 'left' ? '左栏全部标签' : '右栏全部标签');
  function endMove() { setMoving(''); setBefore(undefined); down.current = null; }
  useEffect(() => {
    if (!moving) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') endMove();
    };
    window.addEventListener('keydown',cancel,true);
    window.addEventListener('malo-document-drag-end',endMove);
    return () => {
      window.removeEventListener('keydown',cancel,true);
      window.removeEventListener('malo-document-drag-end',endMove);
    };
  },[moving]);
  return <div className="malo-tab-group" data-group={group.id} data-side={side} data-focused={focused}>
    <div ref={strip} className="malo-tab-strip" role="tablist" aria-label={label}
      data-tight={fit?.tight} data-packed={fit?.packed} data-raised={fit?.high.includes(true)}>
      {displayed.map(({ view, doc, label: name, detail, dirty }, i) => {
        const here = group.current === view.viewId;
        const width = fit?.sizes[i];
        const high = !!fit?.high[i];
        const short = high && width !== undefined && width < 62 && /^\p{Script=Han}{3}/u.test(name)
          ? Array.from(name).slice(0, doc.locked ? 1 : 2).join('') : name;
        const title = detail + (dirty ? ' · ' + t('未保存') : '') + (doc.locked ? ' · ' + t('已锁定') : '');
        const activate = () => onChoose(view, side);
        function request(action: 'switch' | 'close', pointer: boolean) {
          if (pointer && (documentDragClickSuppressed() || !sameTabTarget(down.current, { viewId: view.viewId, action }))) return;
          down.current = null;
          if (action === 'close') onClose(view);
          else activate();
        }
        return <div key={view.viewId} className="malo-tab" data-view={view.viewId} data-document={doc.id} data-current={here}
          data-high={high} data-joined={here && focused} data-insert={!!moving && before === view.viewId}
          style={{width}} data-page-tab={here ? group.id : undefined}
          onPointerDownCapture={event => {
            keyboardTarget.current = undefined;
            if (event.button !== 0) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            const close = event.currentTarget.querySelector('.malo-tab-close')!.getBoundingClientRect();
            const hit = event.clientY >= close.top && event.clientY < close.bottom && event.clientX >= close.left;
            down.current = tabTargetAt(view.viewId, event.clientX - bounds.left, bounds.width,
              hit ? bounds.right - close.left : 0);
          }}
          onPointerCancel={() => { down.current = null; }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(view); } }}
          onDragOver={event => {
            if (!moving) return;
            event.stopPropagation(); event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            setBefore(event.clientX < box.x + box.width / 2 ? view.viewId : items[first+i+1]?.view.viewId);
          }}
          onDrop={event => {
            if (!moving) return;
            event.stopPropagation(); event.preventDefault();
            if (event.dataTransfer.getData('application/x-malo-tab')===moving) relocate(moving, before);
            if (!temporaryReading) endDocumentDrag();
            endMove();
          }}>
          <button type="button" draggable role="tab" aria-selected={here} aria-label={title} title={title}
            className="malo-tab-switch" tabIndex={here ? 0 : -1}
            onDragStart={event => {
              // The tab carries its own document identity. Inside the group it
              // can only reorder; the library uses its usual checked drop path.
              if (!temporaryReading && !beginDocumentDrag(event.dataTransfer, [{kind:'doc',id:doc.id}], name)) {
                event.preventDefault();return;
              }
              if (temporaryReading) event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-malo-tab',view.viewId);
              setMoving(view.viewId);
            }} onDragEnd={endMove}
            onKeyDown={event => {
              if (isCompositionKey(event.nativeEvent) || event.altKey) return;
              if (event.key === 'Delete') { event.preventDefault(); onClose(view); return; }
              const key = event.key;
              if (!['ArrowLeft','ArrowRight','Home','End'].includes(key)) return;
              event.preventDefault(); event.stopPropagation();
              const idx = key === 'Home' ? 0 : key === 'End' ? items.length - 1 :
                (first+i+(key === 'ArrowLeft' ? -1 : 1)+items.length)%items.length;
              if (event.shiftKey) relocate(view.viewId, items[idx > first+i ? idx+1 : idx]?.view.viewId);
              else {
                keyboardTarget.current = items[idx].view.viewId;
                onChoose(items[idx].view, side);
              }
            }}
            onClick={event => request('switch', !!event.detail)}>
            {doc.locked && <MaloIcon name="lock" />}
            <span>{fit?.full || here && fit?.currentFull ? detail : short}</span>{dirty && <i className="malo-unsaved" />}
          </button>
          <OperationHint label={closeName(view,detail)}
            detail={temporaryReading && focused && here ? t('关闭阅读，回到空间') : t('关闭')+'「'+detail+'」'}>
            <button className="malo-tab-close" type="button" aria-label={closeName(view,detail)}
              onClick={event => request('close', !!event.detail)}>
              <MaloIcon name="close" />
            </button>
          </OperationHint>
        </div>;
      })}
    </div>
    <ActionMenu className={'malo-all-tabs caption-list' + (hiddenDirty ? ' has-dirty' : '')}
      label={hiddenDirty ? label+' · '+t('隐藏标签有未保存修改') : label} icon={<MaloIcon name="tabs" />}
      chevron={false} displayLabel="" focusCurrent gap={9} align="end">
      <CaptionChoices title={label} count={items.length} close={t('关闭')}>{()=>items.map(({ view, detail, doc, dirty, source }) => (
        <div className="tab-list-item" key={view.viewId}>
          <MenuItem checked={group.current === view.viewId} aria-current={group.current === view.viewId ? 'location' : undefined}
            aria-label={[doc.displayName||doc.name,source,doc.locked&&t('已锁定'),dirty&&t('未保存')].filter(Boolean).join(' · ')}
            onClick={() => onChoose(view, side)}>
            <MaloIcon name={doc.locked?'lock':'file'}/>
            <span className="caption-choice-name">{doc.displayName||doc.name}<small>{source}</small></span>
            {dirty && <i className="malo-unsaved" />}
          </MenuItem>
          <button className="caption-close-tab" type="button" data-menu-auxiliary
            aria-label={closeName(view,detail)} onClick={() => onClose(view)}><MaloIcon name="close" /></button>
        </div>
      ))}</CaptionChoices>
    </ActionMenu>
    <div className="malo-grab"/>
  </div>;
}

export function WorkspaceCaption({ views, docs, folders, trail, onGo, ...actions }: Actions & {
  folders: readonly {id:string;name:string}[];
  views: WorkspaceViews | null; docs: Doc[]; trail: Trail; onGo: (index: number) => void;
}) {
  const documents = useMemo(() => new Map(docs.map(doc => [doc.id, doc])), [docs]);
  const folderNames = useMemo(() => new Map(folders.map(folder => [folder.id,folder.name])), [folders]);
  if (!views) return <div className="malo-grab" />;
  const open = new Map<string, Doc>();
  for (const tab of [...views.left.tabs, ...views.right?.tabs ?? []]) {
    const doc = documents.get(tab.place.id);
    if (doc) open.set(doc.id,doc);
  }
  const sources = documentSourceLabels([...open.values()], actions.t);
  const location = (doc: Doc) => {
    const label = sources.get(doc.id) ?? documentSourceLabels([doc], actions.t).get(doc.id)!;
    return !doc.filePath && doc.folderId ? folderNames.get(doc.folderId) ?? label : label;
  };
  const repeated = new Set<string>(), seen = new Set<string>();
  for (const doc of open.values()) {
    const key = (doc.displayName || doc.name).toLocaleLowerCase();
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  function tabGroup(group: WorkspaceGroup, side: GroupProps['side']) {
    const sameFormat = side !== 'single' && group.tabs.every(tab => /\.(md|markdown)$/i.test(open.get(tab.place.id)?.name ?? ''));
    const items: Tab[] = [];
    for (const view of group.tabs) {
      const doc = open.get(view.place.id);
      if (!doc) continue;
      const name = doc.displayName || doc.name;
      const source = repeated.has(name.toLocaleLowerCase()) && location(doc);
      const prefix = source ? source + ' / ' : '';
      const label = prefix + (sameFormat ? name.replace(/\.(md|markdown)$/i, '') : name);
      items.push({view, doc, label, source:location(doc), detail: prefix + name, dirty: documentHasDraft(doc)});
    }
    return <TabGroup {...actions} key={group.id} group={group} side={side}
      items={items} focused={group.id === views!.inputGroup}/>;
  }
  return <div className="malo-caption" data-split={!!views.right}
    data-many={!!views.right && views.right.tabs.length > 4}
    data-narrow-left={!!views.right && views.ratio < 30}
    style={{'--columns': views.right ? views.ratio + '% minmax(0,1fr)' : 'minmax(0,1fr)'} as CSSProperties}>
    <div className="malo-grab title-grab" />
    <AccessArrows documents={documents} t={actions.t} trail={trail} onGo={onGo} source={location}
      title={actions.t(!views.right ? '访问记录' : views.inputGroup === views.right.id ? '右栏访问记录' : '左栏访问记录')} />
    {tabGroup(views.left, views.right ? 'left' : 'single')}
    {views.right && tabGroup(views.right, 'right')}
  </div>;
}
