import { documentSourceLabel } from '@/lib/document-source';
import type { ChapterExcerpt } from '@/lib/chapter-excerpt';
import type { ExportResourceIssue, ExportResourceLocation } from '@/lib/export-resource-issue';
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { ReaderDocument } from '@/lib/documents';
import type { ExportContext, ExportParameters } from '@/lib/export-snapshot';
import { activeEditorKind, editorValue, settleBodyInput, settleEditorInput } from '@/lib/editor-session';
import { documentAssetRoot, withDocumentDraft } from '@/lib/document-association';
import { exportResourceContext, exportSourceContent, reusableExportParameters } from '@/lib/export-snapshot';
import { freezeSelection, selectedDocument, selectionExpired, type SelectionCapture, type SelectionScope } from '@/lib/selection-export';
import type { DraftResource } from '@/lib/structured-draft-store';
import { revealStructuredLibraryBlock } from '@/lib/structured-library-session';

type ChapterScope = { ordinal: number; title: string; level: number; source: string; description: string } & ({ headingId: string } | { headingId?: undefined; identity: ChapterExcerpt['identity']; sourceLines: number[] });
export type ChapterExportIntent = { documentId: string; ordinal: number; sourceLine?: number; sourceValue?: string; title?: string; level: number; scope: string; headingId?: string; structuredContent?: string };
type Section = ChapterScope | SelectionScope;

function exportScope(section: Section | undefined, target: ReaderDocument): ExportContext['scope'] {
  if (!section) return { kind: 'document' };
  if ('selection' in section) return { kind: 'selection', length: target.content.length, definitions: section.definitions };
  return { kind: 'chapter', ordinal: section.ordinal, title: section.title, level: section.level };
}

export type OutputRange = 'document' | 'selection' | Omit<ChapterExportIntent,'scope'|'documentId'>;
type DialogTask = { sourceLabel?:string; previousSelection?:SelectionScope; selectionExpired?:boolean; collection?: readonly {key:string;fingerprint:string}[];doc: ReaderDocument; context: ExportContext; parameters?: ExportParameters; section?: Section; message?: string; structuredResources?: DraftResource[] };
type Suspended = { task: DialogTask; parameters: ExportParameters; failed: boolean|'stale' };
type RepairTask = { side: ExportContext['side']; documentId: string; parameters: ExportParameters; section?: Section; issues: ExportResourceIssue[]; sourceContent: string; taskId: string; message?: string };
type Surface = { kind: 'idle' } | { kind: 'dialog'; task: DialogTask } | { kind: 'repair'; task: RepairTask };
type Options = {
  documents: ReaderDocument[];
  latest: () => ReaderDocument[];
  currentId?: string;
  side: (id: string) => ExportContext['side'];
  present: (id: string, scope?: string) => boolean;
  closing: () => boolean;
  openDocument: (id: string, side?:ExportContext['side']) => Promise<boolean>;
  onError: (message: string) => void;
  reveal: (id: string, source: string, line: number, valid: () => boolean) => Promise<boolean>;
  captureStructured?: (id: string) => ReaderDocument | undefined;
  prepareStructuredResources?: (doc: ReaderDocument) => Promise<{ resources: DraftResource[]; release: () => void }>;
  lastSuccessfulParameters?: ExportParameters;
  onSuccessfulParameters?: (parameters: ExportParameters, current: () => boolean) => void | Promise<void>;
  t: (key: string, values?: Record<string, string | number>) => string;
};

/** One owner for the short-lived export scene. Dialogs own output, not navigation. */
export function useExportTask(options: Options) {
  const latest = useRef(options);
  const [surface, setSurface] = useState<Surface>({ kind: 'idle' });
  const scene = useRef(surface), generation = useRef(0), pending = useRef(false);
  const resourceOwner = useRef<(() => void) | undefined>(undefined);
  const owners = useRef(new Map<string, () => void>());
  const [suspended,setSuspended] = useState<Suspended[]>([]);
  const [repairs,setRepairs] = useState<RepairTask[]>([]);
  const lastSuccessful = useRef<ExportParameters | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = options;
    // A repair can disappear on a tab change without an explicit close.
    // Invalidate its pending locate/prepare work before any input can resume.
    if (scene.current.kind === 'repair' && surface.kind === 'idle') {
      generation.current++; pending.current = false;
      resourceOwner.current?.();
      resourceOwner.current = undefined;
    }
    scene.current = surface;
  });
  const publish = (next: Surface) => { scene.current = next; setSurface(next); };
  const end = (taskId?: string) => {
    if (taskId && (scene.current.kind !== 'dialog' || scene.current.task.context.taskId !== taskId)) return;
    generation.current++; pending.current = false; publish({ kind: 'idle' });
    resourceOwner.current?.(); resourceOwner.current = undefined;
  };
  const parkRepair = (task: RepairTask) => {
    setRepairs(prev => prev.some(item => item.taskId === task.taskId) ? prev : [...prev,task]);
  };
  if (suspended.length || repairs.length || surface.kind === 'repair') {
    const included = (id:string) => options.documents.some(doc=>doc.id===id);
    if (suspended.some(item=>!included(item.task.doc.id)))
      setSuspended(suspended.filter(item=>included(item.task.doc.id)));
    if (repairs.some(item=>!included(item.documentId)))
      setRepairs(repairs.filter(item=>included(item.documentId)));
    if (surface.kind === 'repair' && (!included(surface.task.documentId) || !options.present(surface.task.documentId))) {
      if (included(surface.task.documentId)) parkRepair(surface.task);
      setSurface({kind:'idle'});
    }
  }
  useLayoutEffect(() => {
    // Release only discarded leases. resume() first takes its own lease out
    // of this map, so returning to a preview keeps its assets alive.
    for (const [id,release] of owners.current) {
      if (suspended.some(item=>item.task.context.taskId===id)) continue;
      owners.current.delete(id);
      release();
    }
  }, [suspended]);
  const releaseResources = useEffectEvent(() => {
    generation.current++;
    resourceOwner.current?.();
    resourceOwner.current=undefined;
    owners.current.forEach(release=>release());
    owners.current.clear();
  });
  useLayoutEffect(() => () => releaseResources(), []);
  // Keep only the immutable output, its resource lease and task state. The
  // actual preview tree is unmounted while the user is in another document.
  const suspend = (taskId:string, parameters:ExportParameters, failed:boolean|'stale') => {
    const shown = scene.current;
    if (pending.current || latest.current.closing() || shown.kind !== 'dialog' || shown.task.context.taskId !== taskId) return;
    if (resourceOwner.current) owners.current.set(taskId, resourceOwner.current);
    resourceOwner.current = undefined;
    setSuspended(list=>[...list,{task:shown.task,parameters,failed}]);
    end(taskId);
  };
  const resume = async (item:Suspended) => {
    const task = item.task;
    if (pending.current || scene.current.kind === 'dialog' || latest.current.closing() || !suspended.includes(item)) return;
    const request = ++generation.current;
    pending.current = true;
    try {
      await settleBodyInput(task.doc.id);
      const kind = activeEditorKind(task.doc.id);
      if (kind) await settleEditorInput(kind, task.doc.id);
      if (request !== generation.current || latest.current.closing()) return;
      const doc = latest.current.latest().find(doc=>doc.id===task.doc.id);
      if (!doc) return;
      if (doc.structured) latest.current.captureStructured?.(doc.id);
      if (scene.current.kind === 'repair') parkRepair(scene.current.task);
      resourceOwner.current?.();
      resourceOwner.current = owners.current.get(task.context.taskId);
      owners.current.delete(task.context.taskId);
      setSuspended(list=>list.filter(other=>other!==item));
      const selected = task.section && 'selection' in task.section ? task.section : task.previousSelection;
      const selectionExpired = !!selected && (task.selectionExpired || selected.side !== latest.current.side(doc.id) ||
        !latest.current.present(doc.id) || selected.verify?.() === false);
      publish({kind:'dialog',task:selectionExpired ? {...task,selectionExpired} : task});
    } catch {
      latest.current.onError(latest.current.t('请先完成当前输入或插入操作。'));
    } finally { if (request === generation.current) pending.current=false; }
  };

  const prepare = async (documentId: string | undefined, parameters?: ExportParameters, section?: Section, signal?: AbortSignal, chapter?: ChapterExportIntent) => {
    const initial = latest.current.latest().find(doc => doc.id === documentId);
    if (!initial || initial.unloaded || pending.current || latest.current.closing() || signal?.aborted) return false;
    parameters ??= reusableExportParameters(lastSuccessful.current ?? latest.current.lastSuccessfulParameters);
    const shown = scene.current.kind==='dialog' && scene.current.task.doc.id===initial.id ? scene.current.task : undefined;
    const previousSelection = shown?.selectionExpired ? undefined :
      shown?.section && 'selection' in shown.section ? shown.section : shown?.previousSelection;
    const sourceLabel = !initial.filePath && initial.group || documentSourceLabel(initial,latest.current.latest(),latest.current.t);
    const from = shown?.context.side ?? latest.current.side(initial.id);
    const repair = scene.current.kind === 'repair' ? scene.current.task : undefined;
    const replaceRepair = () => {
      if (repair && (repair.documentId !== initial.id || repair.section !== originalSection || chapter)) parkRepair(repair);
    };
    const originalSection = section;
    const request = ++generation.current;
    pending.current = true;
    const valid = () => request === generation.current && !signal?.aborted && !latest.current.closing() && latest.current.latest().some(doc => doc.id === documentId && !doc.unloaded) && (!chapter || !chapter.scope || latest.current.present(initial.id, chapter.scope));
    let preparedResources: { resources: DraftResource[]; release: () => void } | undefined;
    try {
      await settleBodyInput(initial.id);
      if (!valid()) return false;
      if (initial.structured) {
        if (section && 'selection' in section) throw new Error(selectionExpired);
        const doc = latest.current.captureStructured?.(initial.id) ?? latest.current.latest().find(item => item.id === initial.id)!;
        if (!doc.structured) return false;
        const full = exportSourceContent(doc), draft = doc.structured.working ?? doc.structured.saved!;
        let target = structuredClone(doc);
        if (section || chapter) {
          const headingId = chapter?.headingId ?? section?.headingId;
          if (!headingId) throw new Error('章节范围已变化，请重新选择章节导出。');
          if (chapter?.structuredContent !== undefined && chapter.structuredContent !== JSON.stringify(draft.content)) throw new Error('稿件已变化，请重新选择章节导出。');
          const heading = draft.content.blocks.find(block => block.id === headingId);
          if (!heading || heading.kind !== 'heading' || heading.level !== (chapter ?? section)!.level || (chapter ?? section)!.title !== undefined && heading.text !== (chapter ?? section)!.title) throw new Error('章节范围已变化，请重新选择章节导出。');
          const { structuredChapterSnapshot } = await import('@/lib/structured-proofreading');
          if (!valid()) return false;
          const selected = structuredChapterSnapshot(draft, headingId);
          if (!selected) throw new Error('章节范围已变化，请重新选择章节导出。');
          section = { headingId, ordinal: draft.content.blocks.filter(block => block.kind === 'heading').findIndex(block => block.id === headingId), title: heading.text, level: heading.level, source: full, description: latest.current.t('结构稿章节 · 含下属小节与所需资源') };
          target = { ...doc, name: doc.name.replace(/\.[^.]+$/, '') + '-' + heading.text.replace(/[<>:"/\\|?*]/g, '-').slice(0, 80),
            structured: { ...doc.structured, saved: doc.structured.working ? null : selected, working: doc.structured.working ? selected : null, savedAt: doc.structured.working ? null : doc.structured.savedAt } };
        }
        if (!valid() || exportSourceContent(latest.current.latest().find(item => item.id === doc.id)!) !== full) throw new Error('稿件已变化，请重新选择章节导出。');
        if (!latest.current.prepareStructuredResources) throw new Error('校订稿资源暂不可用，请重试。');
        preparedResources = await latest.current.prepareStructuredResources(doc);
        const selectedIds = new Set((target.structured!.working ?? target.structured!.saved!).resourceIds);
        preparedResources.resources = preparedResources.resources.filter(resource => selectedIds.has(resource.id));
        if (!valid() || exportSourceContent(latest.current.latest().find(item => item.id === doc.id)!) !== full) return false;
        replaceRepair();
        const previousOwner = resourceOwner.current; resourceOwner.current = preparedResources.release;
        publish({ kind: 'dialog', task: { doc: target, sourceLabel, structuredResources: preparedResources.resources, parameters, section,
          context: { taskId: crypto.randomUUID(), documentId: doc.id, side: from, scope: exportScope(section, target), sourceContent: full, containsUnsavedChanges: !!doc.structured.working, resourceContext: exportResourceContext(doc) } } });
        preparedResources = undefined; previousOwner?.();
        return true;
      }
      if (section && 'headingId' in section && section.headingId) throw new Error('章节范围已变化，请重新选择章节导出。');
      const kind = activeEditorKind(initial.id);
      const input = kind ? await settleEditorInput(kind, initial.id) : undefined;
      if (!valid()) return false;
      const doc = latest.current.latest().find(item => item.id === initial.id)!;
      const full = input?.value ?? doc.draft ?? doc.content;
      let target = input ? withDocumentDraft(doc, input.value) : doc;
      if (section && 'selection' in section) {
        if (section.format === 'markdown' && section.from !== undefined && section.definitions === undefined && section.value.includes('[') && full.includes(']:')) {
          const { excerptReferences } = await import('@/lib/excerpt-references');
          if (!valid()) return false;
          const live = latest.current.latest().find(item => item.id === doc.id)!;
          if ((editorValue(doc.id) ?? live.draft ?? live.content) !== full || live.filePath !== doc.filePath ||
              live.fileVersion !== doc.fileVersion || exportResourceContext(live) !== exportResourceContext(doc)) throw new Error(selectionExpired);
          const lines = section.sourceLines;
          section = { ...section, ...excerptReferences(full, section.value, lines[0], lines[lines.length - 1], undefined, section.from) };
        }
        const side = latest.current.present(doc.id) ? latest.current.side(doc.id) : undefined;
        target = selectedDocument(doc, full, side, section, latest.current.t('选区'));
      } else if (section || chapter) {
        const { chapterExcerpt } = await import('@/lib/chapter-excerpt');
        if (!valid()) return false;
        if (chapter?.sourceValue !== undefined && chapter.sourceValue !== full.replace(/\r\n|\r/g, '\n')) throw new Error('稿件已变化，请重新选择章节导出。');
        const range = chapter ?? section!;
        const excerpt = chapterExcerpt(full, range.ordinal, chapter?.sourceLine);
        if (!excerpt || excerpt.level !== range.level || range.title !== undefined && excerpt.title !== range.title) throw new Error('章节范围已变化，请重新选择章节导出。');
        if (!chapter && section && 'identity' in section && full !== section.source && (!section.identity.unique || !excerpt.identity.unique || section.identity.sequence !== excerpt.identity.sequence || section.identity.path !== excerpt.identity.path)) throw new Error('章节范围已变化，请重新选择章节导出。');
        const current = latest.current.latest().find(item => item.id === initial.id);
        if (!valid() || (editorValue(initial.id) ?? current?.draft ?? current?.content) !== full) return false;
        section = { ordinal: excerpt.ordinal, title: excerpt.title, level: excerpt.level, source: full, identity: excerpt.identity, sourceLines: excerpt.sourceLines, description: latest.current.t('第{a}—{b}行 · 含下属小节与{n}条引用定义', { a: excerpt.fromLine, b: excerpt.toLine, n: excerpt.definitions }) };
        target = { ...doc, filePath: undefined, assetRoot: documentAssetRoot(doc), association: undefined, name: doc.name.replace(/\.[^.]+$/, '') + '-' + excerpt.title.replace(/[<>:"/\\|?*]/g, '-').slice(0, 80) + '.md', content: excerpt.value, draft: undefined };
      }
      const output = target.draft ?? target.content;
      if (!target.formatSource && (full.includes('#malo-evidence/') || full.includes('资料ID'))) {
        const { portableNoteMarkdown } = await import('@/lib/portable-note');
        if (!valid()) return false;
        const live = latest.current.latest().find(item => item.id === doc.id);
        if (!live || (editorValue(doc.id) ?? live.draft ?? live.content) !== full || live.filePath !== doc.filePath ||
            live.fileVersion !== doc.fileVersion || exportResourceContext(live) !== exportResourceContext(doc))
          throw new Error('稿件或来源已变化，请重新准备后导出。');
        const portable = portableNoteMarkdown(output, full, section?.sourceLines);
        if (section && 'selection' in section && (!latest.current.present(doc.id) || latest.current.side(doc.id) !== section.side))
          throw new Error(selectionExpired);
        if (portable !== output) {
          if (section && 'selection' in section && !portable.trim()) throw new Error(selectionExpired);
          target = { ...target, content: portable, draft: undefined };
        }
      }
      if (!valid()) return false;
      replaceRepair();
      resourceOwner.current?.(); resourceOwner.current = undefined;
      // Refresh leaves the old dialog mounted until the replacement is ready;
      // unmounting it earlier would abort the refresh signal it owns.
      publish({ kind: 'dialog', task: { doc: target, sourceLabel, parameters, section, previousSelection, context: { taskId: crypto.randomUUID(), documentId: doc.id, side: from, scope: exportScope(section, target), sourceContent: full, sourceLines: section?.sourceLines, containsUnsavedChanges: full !== doc.content, sourcePath: doc.filePath, sourceByteVersion: doc.fileVersion, resourceContext: exportResourceContext(doc) } } });
      return true;
    } catch (error) {
      if (valid()) {
        const message = latest.current.t(error instanceof Error ? error.message : '输入尚未提交，请完成当前输入后重试。');
        if (scene.current.kind === 'dialog') publish({ kind: 'dialog', task: { ...scene.current.task, message } });
        else if (scene.current.kind === 'repair') publish({ kind: 'repair', task: { ...scene.current.task, message } });
        else latest.current.onError(message);
      }
      return false;
    } finally { preparedResources?.release(); if (request === generation.current) pending.current = false; }
  };
  const open = (id = latest.current.currentId, annotationIds?: string[]) => {
    if (scene.current.kind === 'dialog') return Promise.resolve(false);
    const repair = scene.current.kind === 'repair' && scene.current.task.documentId === id ? scene.current.task : undefined;
    return prepare(id, annotationIds ? { kind: 'excerpts', paper: 'A4', margin: 18, landscape: false, pageNumbers: true, headerFooter: false, annotationIds: [...annotationIds] } : repair?.parameters, annotationIds ? undefined : repair?.section);
  };
  // A collection contains only explicitly chosen, submitted records. It
  // carries no source path or asset root from the initiating manuscript.
  const openCollection=(id:string,markdown:string,selection:readonly {key:string;fingerprint:string}[])=>{
    if(!selection.length||selection.length>200||!markdown.trim()||pending.current||scene.current.kind==='dialog'||
      latest.current.closing()||!latest.current.latest().some(item=>item.id===id))return false;
    if(scene.current.kind==='repair')parkRepair(scene.current.task);
    resourceOwner.current?.();resourceOwner.current=undefined;
    const name=latest.current.t('批注摘录')+'.md';
    const doc:ReaderDocument={id,name,content:markdown,origin:'本地导入',addedAt:Date.now(),fileKind:'markdown'};
    publish({kind:'dialog',task:{doc,collection:selection,
      parameters:{kind:'markdown',paper:'A4',margin:18,landscape:false,pageNumbers:true,headerFooter:false},
      context:{taskId:crypto.randomUUID(),documentId:id,side:latest.current.side(id),scope:{kind:'annotations',count:selection.length},
        sourceContent:markdown,containsUnsavedChanges:false}}});
    return true;
  };
  const openSelection = (id: string, capture: () => SelectionCapture) => {
    if (scene.current.kind === 'dialog' || pending.current || latest.current.closing()) return;
    const doc = latest.current.latest().find(item => item.id === id);
    try {
      if (!doc || !latest.current.present(id)) throw new Error(selectionExpired);
      const value = capture();
      const source = editorValue(id) ?? doc.draft ?? doc.content;
      const selected = freezeSelection(doc, source, latest.current.side(id), value);
      selected.verify = () => {
        try {
          const actual = capture();
          return typeof value==='string' ? value===actual : !!actual && typeof actual==='object' &&
            value?.value===actual.value && value.from===actual.from;
        } catch { return false; }
      };
      const repair = scene.current.kind === 'repair' && scene.current.task.documentId === id ? scene.current.task : undefined;
      void prepare(id, reusableExportParameters(repair?.parameters), selected);
    } catch (error) {
      latest.current.onError(latest.current.t(error instanceof Error ? error.message : selectionExpired));
    }
  };
  const openChapter = (intent: ChapterExportIntent) => scene.current.kind === 'dialog' ? Promise.resolve(false) : prepare(intent.documentId, scene.current.kind === 'repair' && scene.current.task.documentId === intent.documentId ? scene.current.task.parameters : undefined, undefined, undefined, intent);
  const rememberSuccess = async (taskId: string, parameters: ExportParameters) => {
    const current = () => scene.current.kind === 'dialog' && scene.current.task.context.taskId === taskId;
    if (!current()) return;
    const safe = reusableExportParameters(parameters);
    if (!safe) return;
    await latest.current.onSuccessfulParameters?.(structuredClone(safe), current);
    if (current()) lastSuccessful.current = safe;
  };
  const changeRange = (taskId:string, parameters:ExportParameters, range:OutputRange, signal:AbortSignal) => {
    const task=scene.current.kind==='dialog' && scene.current.task.context.taskId===taskId ? scene.current.task : undefined;
    if (!task || task.collection || task.parameters?.annotationIds) return Promise.resolve(false);
    if (range === 'selection') {
      const selection=task.previousSelection;
      if (!selection || task.selectionExpired || !selection.verify?.()) return Promise.resolve(false);
      return prepare(task.doc.id, parameters, selection, signal);
    }
    if (range === 'document') return prepare(task.doc.id, parameters, undefined, signal);
    return prepare(task.doc.id, parameters, undefined, signal, {...range,documentId:task.doc.id,scope:''});
  };
  const refresh = (taskId: string, parameters: ExportParameters, signal: AbortSignal) => {
    const task = scene.current.kind === 'dialog' && scene.current.task.context.taskId === taskId ? scene.current.task : undefined;
    return task && !task.collection ? prepare(task.doc.id, parameters, task.section, signal) : Promise.resolve(false);
  };
  const locate = async (task: RepairTask, source: string, location: ExportResourceLocation) => {
    if (scene.current.kind !== 'repair' || scene.current.task.taskId !== task.taskId || latest.current.closing() || pending.current) return;
    const request = generation.current;
    const valid = () => request === generation.current && scene.current.kind === 'repair' && scene.current.task.taskId === task.taskId && !latest.current.closing() && latest.current.present(task.documentId);
    try {
      await settleBodyInput(task.documentId);
      if (!valid()) return;
      const kind = activeEditorKind(task.documentId), input = kind ? await settleEditorInput(kind, task.documentId) : undefined;
      if (!valid()) return;
      const doc = latest.current.latest().find(item => item.id === task.documentId);
      if (!doc || doc.unloaded) return;
      const full = input?.value ?? doc.draft ?? doc.content;
      if (full !== task.sourceContent) {
        if (task.section && 'selection' in task.section) {
          publish({ kind: 'repair', task: { ...task, message: latest.current.t(selectionExpired) } });
          return;
        }
        const fresh: ExportResourceIssue[] = [];
        if (task.parameters.kind === 'epub') {
          const { epubExportIssues } = await import('@/lib/document-epub');
          if (!valid()) return;
          fresh.push(...epubExportIssues(withDocumentDraft(doc, full)));
        } else {
          const { renderDocument } = await import('@/lib/markdown');
          if (!valid()) return;
          renderDocument(full, documentAssetRoot(doc), false, false, fresh);
        }
        const issues = task.issues.map(issue => fresh.find(item => item.source === issue.source) ?? { source: issue.source, locations: [] });
        publish({ kind: 'repair', task: { ...task, sourceContent: full, issues, message: latest.current.t('稿件已变化，问题位置已重新核对，请选择当前的位置。') } });
        return;
      }
      if (!task.issues.some(issue => issue.source === source && issue.locations.some(item => item.line === location.line && item.kind === location.kind))) return;
      const revealed = await latest.current.reveal(task.documentId, full, location.line, valid);
      if (valid()) publish({ kind: 'repair', task: { ...task, message: latest.current.t(revealed ? '已定位到源码第{n}行；修复后可返回导出。' : '无法可靠定位，请检查图片地址；导出参数仍保留。', { n: location.line }) } });
    } catch { if (valid()) publish({ kind: 'repair', task: { ...task, message: latest.current.t('无法可靠定位，请检查图片地址；导出参数仍保留。') } }); }
  };
  const repair = async (taskId: string, parameters: ExportParameters, issues: ExportResourceIssue[]) => {
    const task = scene.current.kind === 'dialog' && scene.current.task.context.taskId === taskId ? scene.current.task : undefined;
    if (!task || task.collection || latest.current.closing()) return;
    const request = ++generation.current;
    if (!latest.current.present(task.doc.id) && !await latest.current.openDocument(task.doc.id,task.context.side)) return;
    if (request !== generation.current || latest.current.closing()) return;
    const next: RepairTask = { side:task.context.side, documentId: task.doc.id, parameters, section: task.section, issues: issues.map(issue => ({ ...issue, locations: issue.locations.flatMap(location => { const line = task.context.sourceLines ? task.context.sourceLines[location.line - 1] : location.line; return line ? [{ ...location, line }] : []; }) })), sourceContent: task.context.sourceContent, taskId };
    publish({ kind: 'repair', task: next });
    if (task.doc.structured) {
      const targets = next.issues.filter(issue => issue.structured);
      if (targets.length === 1) { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); await locateStructured(next, targets[0]); }
      return;
    }
    const positions = next.issues.flatMap(issue => issue.locations.map(location => ({ source: issue.source, location })));
    if (positions.length === 1) { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); await locate(next, positions[0].source, positions[0].location); }
    else if (!positions.length) publish({ kind: 'repair', task: { ...next, message: latest.current.t('无法可靠定位，请检查图片地址；导出参数仍保留。') } });
  };
  async function locateStructured(task: RepairTask, issue: ExportResourceIssue) {
    const target = issue.structured;
    if (!target || target.materialId !== task.documentId || scene.current.kind !== 'repair' || scene.current.task.taskId !== task.taskId || latest.current.closing() || pending.current) return;
    const { structuredBlocks } = await import('@/lib/structured-proofreading');
    if (scene.current.kind !== 'repair' || scene.current.task.taskId !== task.taskId || latest.current.closing()) return;
    const doc = latest.current.latest().find(item => item.id === task.documentId), content = doc?.structured?.working?.content ?? doc?.structured?.saved?.content;
    const exists = content && structuredBlocks(content).some(block => block.id === target.blockId);
    const revealed = exists && latest.current.present(task.documentId) && revealStructuredLibraryBlock(task.documentId, target.blockId);
    publish({ kind: 'repair', task: { ...task, message: latest.current.t(revealed ? '已定位到结构稿对象；修复后可返回导出。' : '对应对象已变化或暂不可定位；导出参数仍保留。') } });
  }
  const resumeRepair = async (item:RepairTask) => {
    if (scene.current.kind === 'dialog' || pending.current || latest.current.closing() || !repairs.includes(item)) return;
    const request = ++generation.current;
    if (!latest.current.present(item.documentId)) {
      if (!await latest.current.openDocument(item.documentId,item.side)) return;
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    }
    if (request !== generation.current || latest.current.closing() || !latest.current.present(item.documentId)) return;
    if (scene.current.kind === 'repair') parkRepair(scene.current.task);
    resourceOwner.current?.(); resourceOwner.current=undefined;
    setRepairs(list=>list.filter(other=>other!==item));
    publish({kind:'repair',task:item});
  };
  const dialogs = suspended.map(item=>item.task);
  if (surface.kind === 'dialog') dialogs.push(surface.task);
  return { dialogs, changeRange, suspended, suspend, resume, repairs, resumeRepair, dialog: surface.kind === 'dialog' ? surface.task : null, repair: surface.kind === 'repair' ? surface.task : null, open, openChapter, openSelection, openCollection, refresh, rememberSuccess, returnToRepair: repair, locate: (source: string, location: ExportResourceLocation) => scene.current.kind === 'repair' ? locate(scene.current.task, source, location) : Promise.resolve(), locateStructured: (issue: ExportResourceIssue) => scene.current.kind === 'repair' ? locateStructured(scene.current.task, issue) : Promise.resolve(), end, isPreparing: () => pending.current };
}
