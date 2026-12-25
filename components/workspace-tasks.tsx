import {
  createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode,
} from 'react';
import { MaloIcon, type MaloSymbol } from './malo-icon';
import { ActionMenu, MenuItem } from './workspace-controls';

type T = (key: string) => string;
type Placement = 'label' | 'count' | 'local';
export type WorkspaceTask = {
  key: string;
  kind: 'answer' | 'recognition' | 'export' | 'import';
  name: string;
  description: string;
  rowTitle?: string;
  badge?: string;
  origin: string;
  state: string;
  documentId?: string;
  side?: 'single' | 'left' | 'right';
  attention?: 'error' | 'fresh' | 'busy';
  resume: () => void;
};
const glyphs: Record<WorkspaceTask['kind'],MaloSymbol> = {
  answer: 'returnAI', recognition: 'returnOCR', export: 'returnExport', import: 'returnImport',
};
type Shelf = { tasks:WorkspaceTask[]; placement:Placement; setPlacement:(value:Placement)=>void };
const Context = createContext<Shelf | null>(null);

export function TaskProvider({ tasks, children }: { tasks:WorkspaceTask[]; children:ReactNode }) {
  const [placement,setPlacement] = useState<Placement>('local');
  return <Context value={{tasks,placement,setPlacement}}>{children}</Context>;
}

// Only the task owner's original entry gets the local return. The Malo
// menu also keeps a keyboard route to tasks whose tab is no longer visible.
export function useLocalTasks() {
  const value = useContext(Context);
  return value?.placement === 'local' ? value.tasks : [];
}
export function useTitleTask(key:string) {
  const shelf=useContext(Context);
  return !!shelf && shelf.placement!=='local' && shelf.tasks.some(task=>task.key===key);
}
export function LocalTaskRows({documentId}:{documentId?:string}) {
  const tasks = useLocalTasks().filter(task => !documentId || task.documentId === documentId);
  if (!tasks.length) return null;
  return <><hr/>{tasks.map(item => <MenuItem key={item.key} onClick={item.resume}
    title={describe(item)} aria-label={describe(item)}>
    <MaloIcon name={glyphs[item.kind]}/>{item.name}{tasks.length > 1 && ' · ' + item.origin}
  </MenuItem>)}</>;
}
const describe = (task: WorkspaceTask) => [task.name,task.origin,task.state].filter(Boolean).join('，');

export function WorkspaceTasks({ t }: { t:T }) {
  const shelf = useContext(Context);
  if (!shelf?.tasks.length) return null;
  return <TaskBar {...shelf} t={t}/>;
}

function TaskBar({tasks,placement,setPlacement,t}:Shelf & { t:T }) {
  const root = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  // The single button and the menu replace each other. Check focus just before
  // removal, while the old trigger (or a menu item) is still connected.
  const bindRoot = useCallback((element:HTMLDivElement | null) => {
    if (!element) return;
    root.current = element;
    if (hadFocus.current && document.activeElement === document.body) {
      element.querySelector<HTMLElement>('.malo-task-key,.malo-task-list>button')?.focus({preventScroll:true});
    }
    return () => {
      hadFocus.current = element.contains(document.activeElement);
      root.current = null;
    };
  },[]);
  const single = tasks.length === 1 ? tasks[0] : undefined;
  const full = single?.name ?? t('任务');
  const count = String(tasks.length);
  useLayoutEffect(() => {
    const element = root.current;
    const title = element?.closest('header');
    if (!element || !title) return;
    let last: Placement | undefined;
    const measure = () => {
      const access = title.querySelector('.malo-access')?.getBoundingClientRect();
      const group = title.querySelector('.malo-tab-group:not([data-side="left"])');
      const end = group?.querySelector('.malo-all-tabs')?.getBoundingClientRect();
      const start = title.querySelector('.malo-brand')!.getBoundingClientRect();
      const limit = title.querySelector('.window-controls')?.getBoundingClientRect().left ??
        title.getBoundingClientRect().right;
      const stacked = !!access && !!end && access.bottom <= end.top + 1;
      const available = limit - (stacked ? access.right : end?.right ?? start.right) - 13 - 28;
      const h = stacked ? access.height : group?.getBoundingClientRect().height ?? start.height;
      const labelWidth = element.querySelector<HTMLElement>('.malo-task-width')!.offsetWidth;
      const mode = available < 54 + Math.max(0,count.length - 1) * 10 ? 'local' :
        available >= labelWidth && !title.querySelector('[data-split=true]') ? 'label' : 'count';
      const bottom = stacked ? start.height - h + 5 : 5;
      element.style.bottom = stacked ? 'auto' : bottom + 'px';
      element.style.top = stacked ? Math.max(0,(h - 30)/2) + 'px' : 'auto';
      if (last !== mode) {
        if (mode === 'local') {
          const ownedFocus = element.contains(document.activeElement);
          element.querySelector<HTMLElement>(':popover-open')?.hidePopover();
          if (ownedFocus) {
            title.querySelector<HTMLElement>('.malo-brand .action-menu>button')?.focus({preventScroll:true});
          }
        }
        last=mode;setPlacement(mode);
      }
    };
    const resize = new ResizeObserver(measure);
    const watch = () => {
      resize.disconnect();resize.observe(title);
      title.querySelectorAll('.malo-tab-group>.malo-grab,.malo-task-width,.malo-access,.window-controls,.malo-brand').forEach(node=>resize.observe(node));
      measure();
    };
    const mutation = new MutationObserver(watch);
    mutation.observe(title,{subtree:true,childList:true,attributeFilter:['data-split','data-side']});
    watch();
    return () => {resize.disconnect();mutation.disconnect();};
  },[full,count,setPlacement]);
  const compact = placement === 'count';
  const title = single ? describe(single) : t('可继续的任务') + ' · ' + count;
  return <div key={single ? 'single' : 'list'} ref={bindRoot} className="malo-tasks" data-place={placement}>
    <span className="malo-task-width" aria-hidden="true">{full}{!single && count}</span>
    {single ?
      <button type="button" className="malo-task-key" aria-label={title} title={title}
        onClick={single.resume} data-state={single.attention}>
        <MaloIcon name={glyphs[single.kind]}/>{compact ? <b>1</b> : full}
      </button> :
      <ActionMenu displayLabel="" label={title} triggerTitle={title} className="malo-task-list" align="end" gap={7} chevron={false}
        icon={<><MaloIcon name="tasks" size={17}/>{!compact && full}<b>{count}</b></>}>
        <div className="malo-task-heading">{t('任务')}
          <button type="button" data-menu-auxiliary aria-label={t('收起任务列表')} onClick={event=>{
            const menu = event.currentTarget.closest<HTMLElement>('[popover]');
            menu?.hidePopover();
            root.current?.querySelector<HTMLElement>('.malo-task-list>button')?.focus();
          }}><MaloIcon name="close"/></button>
        </div>
        {tasks.map(item => <MenuItem key={item.key} aria-label={describe(item)} title={item.description+' · '+describe(item)} data-state={item.attention} onClick={item.resume}>
          <span className="malo-task-symbol" data-kind={item.kind}><MaloIcon name={glyphs[item.kind]} size={18}/></span>
          <span><strong>{item.rowTitle ?? item.description}</strong><small>{item.origin}</small></span>
          <span className="malo-task-flag">
            {item.attention==='error' && <MaloIcon name="failed" size={14}/>}
            {item.attention==='busy' && <MaloIcon name="busy" size={14}/>}
            {item.badge ?? item.state}</span>
        </MenuItem>)}
      </ActionMenu>}
  </div>;
}
