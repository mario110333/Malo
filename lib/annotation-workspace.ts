import type { Annotation, TextAnchor } from './annotations';

export type AnnotationDraft = { reply: string; edit: string | null };
export type UnsubmittedAnnotation = AnnotationDraft & {documentId:string;annotationId:string;anchor?:TextAnchor};
export type NewCommentDraft = UnsubmittedAnnotation & {anchor:TextAnchor};
export type AnnotationFilter = 'all' | 'open' | 'resolved' | 'unlinked';
export type AnnotationView = { query: string; status: AnnotationFilter; filtering: boolean; selecting: boolean; selected: readonly string[] };
const emptyDraft: AnnotationDraft = { reply: '', edit: null };
const emptyView: AnnotationView = { query: '', status: 'all', filtering: false, selecting: false, selected: [] };
const key = (doc: string, annotation: string) => JSON.stringify([doc, annotation]);

/** Window-scoped input, never persisted as a submitted annotation. */
export class AnnotationWorkspace {
  private drafts = new Map<string, AnnotationDraft>();
  // Only drafts explicitly retained in the window close review survive a
  // restart. They never become posted annotations or enter exported content.
  private retained:UnsubmittedAnnotation[] = [];
  private comments:NewCommentDraft[] = [];
  readComments = () => this.comments;
  subscribeComments = (listener:()=>void) => this.subscribe('comments',listener);
  compose(draft:NewCommentDraft, discard=false) {
    this.comments = this.comments.filter(row=>row.annotationId!==draft.annotationId);
    if (!discard) this.comments.push(draft);
    else this.forget(draft.documentId,draft.annotationId);
    this.emit('comments');
  }
  readRetained = () => this.retained;
  subscribeRetained = (listener:()=>void) => this.subscribe('retained',listener);
  private forget(doc:string,annotation:string) {
    if (!this.retained.some(item=>item.documentId===doc && item.annotationId===annotation)) return;
    this.retained = this.retained.filter(item=>item.documentId!==doc || item.annotationId!==annotation);
    this.emit('retained');
  }
  restore(drafts:readonly UnsubmittedAnnotation[],annotations:readonly Annotation[]) {
    if (!drafts.length && !this.retained.length && !this.comments.length) return;
    const members=new Set(annotations.map(annotation=>key(annotation.documentId,annotation.id)));
    this.retained=drafts.filter(item=>item.anchor || members.has(key(item.documentId,item.annotationId)));
    this.comments=this.retained.filter((item): item is NewCommentDraft=>!!item.anchor);
    this.emit('comments');
    for (const item of this.retained) {
      if (item.anchor) continue;
      this.drafts.set(key(item.documentId,item.annotationId),{reply:item.reply,edit:item.edit});
      this.emit(this.draftKey(item.documentId,item.annotationId));
    }
    this.emit('retained');
  }
  pending(annotations:readonly Annotation[]):UnsubmittedAnnotation[] {
    const current:UnsubmittedAnnotation[]=this.comments.filter(item=>!!item.reply.trim());
    if (this.drafts.size===0) return current;
    return current.concat(annotations.flatMap(item=>{
      const value=this.draft(item.documentId,item.id);
      if (!value.reply.trim() && (value.edit===null || value.edit===item.note)) return [];
      return [{documentId:item.documentId,annotationId:item.id,...value}];
    }));
  }
  private views = new Map<string, AnnotationView>();
  private listeners = new Map<string, Set<() => void>>();
  subscribe(token: string, listener: () => void) {
    const listeners = this.listeners.get(token) ?? new Set();
    listeners.add(listener); this.listeners.set(token, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(token); };
  }
  private emit(token: string) { this.listeners.get(token)?.forEach(listener => listener()); }
  draftKey(doc: string, annotation: string) { return 'draft:' + key(doc, annotation); }
  viewKey(doc: string) { return 'view:' + doc; }
  draft(doc: string, annotation: string) { return this.drafts.get(key(doc, annotation)) ?? emptyDraft; }
  write(doc: string, annotation: string, patch: Partial<AnnotationDraft>) {
    const next = { ...this.draft(doc, annotation), ...patch }, token = key(doc, annotation);
    if (!next.reply && next.edit === null) this.drafts.delete(token); else this.drafts.set(token, next);
    // A posted or explicitly cleared reply must not return on next launch.
    const previous = this.retained.find(item=>item.documentId===doc && item.annotationId===annotation);
    if (previous && ((!next.reply && previous.reply) || (next.edit===null && previous.edit!==null))) {
      if (next.reply || next.edit!==null) {
        this.retained = this.retained.map(item=>item===previous ? {...previous,...next} : item);
        this.emit('retained');
      } else this.forget(doc,annotation);
    }
    this.emit(this.draftKey(doc, annotation));
  }
  view(doc: string) { return this.views.get(doc) ?? emptyView; }
  changeView(doc: string, patch: Partial<AnnotationView>) {
    this.views.set(doc, { ...this.view(doc), ...patch }); this.emit(this.viewKey(doc));
  }
  prune(documentIds: readonly string[], annotations: readonly Annotation[]) {
    const docs = new Set(documentIds), valid = new Set(annotations.map(item => key(item.documentId, item.id)));
    if (this.comments.some(item=>!docs.has(item.documentId))) {
      this.comments=this.comments.filter(item=>docs.has(item.documentId));
      this.emit('comments');
    }
    for (const item of this.comments) valid.add(key(item.documentId,item.annotationId));
    for (const token of this.drafts.keys()) if (!valid.has(token)) { this.drafts.delete(token); this.emit('draft:' + token); }
    if (this.retained.some(item=>!valid.has(key(item.documentId,item.annotationId)))) {
      this.retained=this.retained.filter(item=>valid.has(key(item.documentId,item.annotationId)));
      this.emit('retained');
    }
    for (const [doc, view] of this.views) {
      if (!docs.has(doc)) { this.views.delete(doc); this.emit(this.viewKey(doc)); continue; }
      const selected = view.selected.filter(id => valid.has(key(doc, id)));
      if (selected.length !== view.selected.length) this.changeView(doc, { selected });
    }
  }
}

export function filterAnnotations(items: readonly Annotation[], query: string, status: AnnotationFilter, unresolved: ReadonlySet<string>) {
  const needle = query.trim().normalize('NFKC').toLowerCase();
  return items.filter(item => {
    if (status === 'open' && (item.kind !== 'comment' || item.resolved)) return false;
    if (status === 'resolved' && (item.kind !== 'comment' || !item.resolved)) return false;
    if (status === 'unlinked' && !unresolved.has(item.id)) return false;
    return !needle || [item.anchor.quote, item.note, ...(item.replies ?? []).map(reply => reply.text)].some(text => text.normalize('NFKC').toLowerCase().includes(needle));
  });
}
