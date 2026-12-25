import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import {
  ArrowLeft, BookOpen, ChevronRight, Feather, Languages, ListCollapse, PenLine, Plus, RotateCcw,
  Trash2, Undo2, WandSparkles,
} from 'lucide-react';
import {
  AI_TOOL_PROMPT_LIMIT,
  DEFAULT_AI_TOOLS,
  getAiTools,
  removeAiTool,
  updateAiTools,
  type AiTool,
  type AiToolId,
  type BuiltinAiAction,
} from '@/lib/ai-tools';
import type { AiSettingsDraftHandle } from './ai-settings-draft';
import { Button } from './ui/button';
import './ai-tool-settings.css';

const builtins = {
  explain: { icon: BookOpen, purpose: '说明选中文字的含义' },
  translate: { icon: Languages, purpose: '在中文与英文之间翻译' },
  summarize: { icon: ListCollapse, purpose: '提取选段的关键信息' },
  polish: { icon: Feather, purpose: '改善措辞并保留原意' },
  rewrite: { icon: PenLine, purpose: '调整表达与内容顺序' },
};

type DeletedTool = { tool: AiTool; draft?: AiTool; index: number };
type ToolField = 'label' | 'prompt';
type FocusRequest = { target: 'detail' | 'new-tool' | 'name' | 'prompt' | 'list' };

export function AiToolSettings({
  t, ref, active = true,
}: {
  t: (key: string) => string;
  ref?: Ref<AiSettingsDraftHandle>;
  active?: boolean;
}) {
  const [tools, setTools] = useState(getAiTools);
  const [drafts, setDrafts] = useState<Partial<Record<AiToolId, AiTool>>>({});
  const [selected, setSelected] = useState<AiToolId | null>(null);
  const [deleted, setDeleted] = useState<DeletedTool[]>([]);
  const [invalid, setInvalid] = useState<ToolField | null>(null);
  const [feedback, setFeedback] = useState({ message: '', error: false });
  const editedTools = Object.values(drafts).filter(tool => tool !== undefined);
  const root = useRef<HTMLDivElement>(null);
  const toolLinks = useRef(new Map<AiToolId, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const promptPositions = useRef(new Map<AiToolId,{start:number;end:number;top:number}>());
  const listPosition = useRef<{ top: number; tool: AiToolId | null }>({ top: 0, tool: null });
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const focused = useRef<FocusRequest | null>(null);

  const existing = tools.find(tool => tool.id === selected);
  const draft = (selected && drafts[selected]) || existing;
  const defaults = DEFAULT_AI_TOOLS.find(tool => tool.id === selected);
  const name = (tool: AiTool) => tool.id.startsWith('custom:')
    ? tool.label.trim() || t('新建工具')
    : t(tool.label);
  const scrollPage = () => root.current?.closest<HTMLElement>('.settings-page');
  useEffect(()=>{
    if(!feedback.message || feedback.error)return;
    const timer=window.setTimeout(()=>setFeedback({message:'',error:false}),3200);
    return ()=>window.clearTimeout(timer);
  },[feedback]);

  useLayoutEffect(() => {
    if (!active || !focusRequest || focused.current === focusRequest) return;
    focused.current = focusRequest;
    const { target } = focusRequest;
    const page = scrollPage();
    if (target === 'list') {
      const { top, tool } = listPosition.current;
      if (page) page.scrollTop = top;
      ((tool && toolLinks.current.get(tool)) || addButton.current)?.focus({ preventScroll: true });
      return;
    }
    if ((target === 'detail' || target === 'new-tool') && page) page.scrollTop = 0;
    const field = target === 'prompt' ? promptField : target === 'detail' ? detailTitle : nameField;
    if (target === 'detail') {
      field.current?.focus({ preventScroll: true });
      const position=selected && promptPositions.current.get(selected);
      if(position && promptField.current) {
        promptField.current.setSelectionRange(position.start,position.end);
        promptField.current.scrollTop=position.top;
      }
    } else {
      const frame = requestAnimationFrame(() => field.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [active, focusRequest, selected]);

  const openTool = (tool: AiToolId, fromAdd = false) => {
    listPosition.current = { top: scrollPage()?.scrollTop ?? 0, tool: fromAdd ? null : tool };
    setFocusRequest({ target: fromAdd ? 'new-tool' : 'detail' });
    setInvalid(null);
    setFeedback({ message: '', error: false });
    setSelected(tool);
  };
  const addTool = () => {
    const tool: AiTool = { id: `custom:${crypto.randomUUID()}`, label: '', prompt: '' };
    setDrafts(current => ({ ...current, [tool.id]: tool }));
    openTool(tool.id, true);
  };
  const backToList = () => {
    const input=promptField.current;
    if(selected && input)promptPositions.current.set(selected,{start:input.selectionStart,end:input.selectionEnd,top:input.scrollTop});
    setFeedback({ message: '', error: false });
    setInvalid(null);
    setFocusRequest({ target: 'list' });
    setSelected(null);
  };
  const change = (tool: AiTool) => {
    setDrafts(current => {
      const next = { ...current };
      if (existing?.prompt === tool.prompt && existing.label === tool.label) delete next[tool.id];
      else next[tool.id] = tool;
      return next;
    });
    setInvalid(null);
    setFeedback({ message: '', error: false });
  };
  const save = (items: AiTool[]) => {
    for (const tool of items) {
      const field = !tool.label.trim() ? 'label' : !tool.prompt.trim() ? 'prompt' : null;
      if (!field) continue;
      if (selected === null) listPosition.current = { top: scrollPage()?.scrollTop ?? 0, tool: tool.id };
      setFocusRequest({ target: field === 'label' ? 'name' : 'prompt' });
      setSelected(tool.id);
      setInvalid(field);
      setFeedback({ message: '', error: false });
      return false;
    }
    try {
      updateAiTools(items);
      setTools(getAiTools());
      setDrafts(current => {
        const next = { ...current };
        for (const tool of items) delete next[tool.id];
        return next;
      });
      setFeedback({ message: '提示词已保存', error: false });
      return true;
    } catch {
      setFeedback({ message: '无法保存工具设置，编辑内容已保留。', error: true });
      return false;
    }
  };
  useImperativeHandle(ref, () => ({
    isDirty: () => editedTools.length > 0,
    save: () => editedTools.length === 0 || save(editedTools),
  }));

  const remove = (tool: AiTool) => {
    const index = tools.findIndex(item => item.id === tool.id);
    try {
      if (index >= 0) removeAiTool(tool.id);
      setTools(current => current.filter(item => item.id !== tool.id));
      setDrafts(current => {
        const next = { ...current };
        delete next[tool.id];
        return next;
      });
      setDeleted(current => [...current, { tool: tools[index] ?? tool, draft: drafts[tool.id], index }]);
      backToList();
    } catch {
      setFeedback({ message: '无法删除工具', error: true });
    }
  };
  const undo = ({ tool, draft: oldDraft, index }: DeletedTool) => {
    try {
      if (index >= 0) {
        updateAiTools([tool]);
        setTools(current => current.toSpliced(index, 0, tool));
      }
      if (oldDraft) setDrafts(current => ({ ...current, [tool.id]: oldDraft }));
      listPosition.current = { top: scrollPage()?.scrollTop ?? 0, tool: tool.id };
      setFocusRequest({ target: 'list' });
      setDeleted(current => current.filter(item => item.tool.id !== tool.id));
      setFeedback({ message: '工具已恢复', error: false });
    } catch {
      setFeedback({ message: '无法恢复工具', error: true });
    }
  };

  const customTools = tools.filter(tool => tool.id.startsWith('custom:'));
  for (const tool of editedTools) {
    if (tool.id.startsWith('custom:') && !customTools.some(item => item.id === tool.id)) customTools.push(tool);
  }
  const renderRow = (tool: AiTool) => {
    const entry = drafts[tool.id] ?? tool;
    const meta = builtins[tool.id as BuiltinAiAction];
    const Icon = meta?.icon ?? WandSparkles;
    const description = meta ? t(meta.purpose) : entry.prompt.trim();
    const detailsId = `ai-tool-purpose-${tool.id}`;
    return <li key={tool.id}>
      <Button
        ref={button => {
          if (button) toolLinks.current.set(tool.id, button);
          else toolLinks.current.delete(tool.id);
        }}
        variant="ghost"
        className="ai-tool-row"
        aria-label={name(entry)}
        aria-describedby={description ? detailsId : undefined}
        onClick={() => openTool(tool.id)}
      >
        <Icon aria-hidden="true" className="ai-tool-card-icon" />
        <span className="ai-tool-row-copy">
          <span>{name(entry)}</span>
          {description && <small id={detailsId}>{description}</small>}
        </span>
        {drafts[tool.id] && <small className="ai-tool-draft-label">{t('工具草稿')}</small>}
        <ChevronRight aria-hidden="true" />
      </Button>
    </li>;
  };
  const status = feedback.error
    ? <p className="ai-tool-feedback" role="alert">{t(feedback.message)}</p>
    : feedback.message && <output className="ai-tool-feedback">{t(feedback.message)}</output>;

  return <div className="ai-tool-settings" ref={root}>
    {draft ? <>
      <div className="ai-tool-detail-head">
        <Button variant="ghost" size="sm" onClick={backToList}><ArrowLeft />{t('返回工具列表')}</Button>
        <h4 ref={detailTitle} tabIndex={-1}>{name(existing ?? draft)}</h4>
        {defaults && <p className="setting-help">{t(builtins[defaults.id as BuiltinAiAction].purpose)}</p>}
      </div>
      {!defaults && <div className="ai-tool-field">
        <label htmlFor="ai-tool-name">{t('工具名称')}</label>
        <input
          id="ai-tool-name"
          ref={nameField}
          value={draft.label}
          maxLength={80}
          aria-invalid={invalid === 'label' || undefined}
          aria-describedby={invalid === 'label' ? 'ai-tool-field-error' : undefined}
          onChange={event => change({ ...draft, label: event.target.value })}
        />
        {invalid === 'label' && <p id="ai-tool-field-error" role="alert">{t('请输入工具名称')}</p>}
      </div>}
      <div className="ai-tool-field">
        <label htmlFor="ai-tool-prompt">{t('提示词')}</label>
        <textarea
          id="ai-tool-prompt"
          ref={promptField}
          rows={6}
          value={draft.prompt}
          maxLength={AI_TOOL_PROMPT_LIMIT}
          aria-invalid={invalid === 'prompt' || undefined}
          aria-describedby={invalid === 'prompt' ? 'ai-tool-field-error' : undefined}
          onChange={event => change({ ...draft, prompt: event.target.value })}
        />
        {invalid === 'prompt' && <p id="ai-tool-field-error" role="alert">{t('请输入提示词')}</p>}
      </div>
      {status}
      <div className="ai-tool-actions">
        {defaults
          ? <Button variant="outline" size="sm" disabled={draft.prompt === defaults.prompt} onClick={() => change({ ...draft, prompt: defaults.prompt })}>
            <RotateCcw />{t('恢复默认提示词')}
          </Button>
          : <Button variant="outline" size="sm" onClick={() => remove(draft)}>
            <Trash2 />{t('删除工具')}
          </Button>}
        <Button size="sm" disabled={!drafts[draft.id]} onClick={() => save([draft])}>{t(existing?'保存更改':'创建工具')}</Button>
      </div>
    </> : <>
      <section aria-labelledby="ai-builtin-tools">
        <h4 id="ai-builtin-tools">{t('内置工具')}</h4>
        <ul className="ai-tool-list">{tools.filter(tool => !tool.id.startsWith('custom:')).map(renderRow)}</ul>
      </section>
      <section aria-labelledby="ai-custom-tools">
        <div className="ai-tool-group-head">
          <h4 id="ai-custom-tools">{t('自定义工具')}</h4>
          <Button ref={addButton} variant="outline" size="sm" onClick={addTool}><Plus />{t('新建工具')}</Button>
        </div>
        {deleted.map(item => <div className="ai-tool-undo" key={item.tool.id}>
          <output>{t('工具已删除：')}{name(item.draft ?? item.tool)}</output>
          <Button variant="ghost" size="sm" onClick={() => undo(item)}><Undo2 />{t('撤销')}</Button>
        </div>)}
        {status}
        {customTools.length
          ? <ul className="ai-tool-list">{customTools.map(renderRow)}</ul>
          : <p className="setting-help">{t('暂无自定义工具')}</p>}
      </section>
    </>}
  </div>;
}
