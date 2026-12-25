import { useLayoutEffect, useMemo, useRef } from 'react';
import type { AnnotationCollectionBindings } from '@/components/annotation-workspace';
import type { Annotation } from '@/lib/annotations';
import { checkedAnnotationRevision, describeAnnotation } from '@/lib/annotation-source';
import type { ReaderDocument } from '@/lib/documents';
import { documentSourceLabels } from '@/lib/document-source';
import type { ReaderSnapshot, ReaderStorage } from '@/lib/reader-storage';
import { annotationResultKey, queryCommittedAnnotations, type AnnotationEvidence } from '@/lib/selection-ai-annotations';
import { manuscriptEvidenceVersion } from '@/lib/library-evidence-session';
import { captureLibraryHtmlEvidence } from '@/lib/selection-ai-html-evidence';
import type { EvidenceVersion } from '@/lib/selection-ai-evidence';
import { noteCitationLink } from '@/lib/selection-ai-note-citation';
import { evidenceMarkdownText } from '@/lib/selection-ai-markdown';

type Options = {
  t: (key: string) => string;
  documents: readonly ReaderDocument[];
  storage: ReaderStorage;
  read: () => ReaderSnapshot;
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  canSave: () => boolean;
  publish: (document: ReaderDocument) => void;
};

export function collectionSource(output:ReaderDocument,selected:readonly {key:string;fingerprint:string}[],
  annotations:readonly Annotation[],docs:readonly ReaderDocument[]) {
  const wanted=new Set(selected.map(row=>row.key));
  if(!wanted.size||wanted.size!==selected.length)return;
  const material=new Map(docs.map(doc=>[doc.id,doc]));
  const slots=new Map<string,string>();
  for(const note of annotations){
    const key=annotationResultKey(note.documentId,note.id);
    if(!wanted.has(key))continue;
    slots.set(key,JSON.stringify([note,describeAnnotation(note,material.get(note.documentId))]));
  }
  if(selected.every(row=>slots.get(row.key)===row.fingerprint))return output;
}

async function noteSourceLinks(snapshot:ReaderSnapshot, sources:readonly {annotation:Annotation; evidence:AnnotationEvidence}[]) {
  const documents=new Map(snapshot.imported.map(doc=>[doc.id,doc]));
  const versions=new Map<string,EvidenceVersion>(), links:string[]=[];
  for(const {annotation,evidence} of sources) {
    const doc=documents.get(annotation.documentId), {start,quote,fingerprint}=annotation.anchor;
    if(!doc||doc.unloaded||doc.structured||!quote.trim()||quote.length>5000)continue;
    if(evidence.availability==='stale'||evidence.availability==='missing'||
      (annotation.anchor.source !== undefined && evidence.availability!=='current'))continue;
    const format=doc.formatSource;
    let version=versions.get(doc.id), unitId='rendered-body';
    if(format?.kind==='html') {
      if(!fingerprint.startsWith(`html-v1:${format.source.byteVersion}:${encodeURIComponent(format.parserVersion)}:`)
        ||doc.content.slice(start,start+quote.length)!==quote)continue;
      unitId='html-safe-reflow:html';
      if(!version)version=(await captureLibraryHtmlEvidence(doc,{documentId:doc.id,kind:'html',source:format.source,
        parserVersion:format.parserVersion,chapterId:'html',basis:'html-safe-reflow',textUnit:'utf16',from:start,to:start+quote.length,quote})).captured.version;
    } else {
      if(format||!/^\d+:\d+$/u.test(fingerprint))continue;
      if(!version)version=await manuscriptEvidenceVersion(doc);
    }
    versions.set(doc.id,version);
    const link=noteCitationLink(version,{quote,start,location:{unitId}},quote,{id:annotation.id,fingerprint});
    links.push(`- ${evidenceMarkdownText(evidence.title)} · ${evidenceMarkdownText(quote.slice(0,48))} · ${link}`);
  }
  return links.length?'\n## 返回批注原文\n\n'+links.join('\n')+'\n':'';
}

/** Collection saves are independent of the question panel's captured evidence session. */
export function useLibraryAnnotationCollection(options: Options): AnnotationCollectionBindings {
  const latest = useRef(options), saving = useRef(false);
  const index = useRef<{ documents: readonly ReaderDocument[]; byId: Map<string, ReaderDocument> } | null>(null);
  useLayoutEffect(() => { latest.current = options; });
  const { documents } = options;
  const collectionDocuments = useMemo(() => {
    // Resolve local display hints only when a duplicate title is shown.
    // Never put a directory into evidence, exported text or an AI request.
    let labels: Map<string,string> | undefined;
    return documents.map(doc => ({ documentId: doc.id, title: doc.displayName || doc.name,
      revision: doc.draft === undefined ? doc.fileVersion ?? null : null,
      get checkedRevision() { return checkedAnnotationRevision(doc); },
      get sourceHint() {
        labels ??= documentSourceLabels(documents, () => '');
        const suffix = labels.get(doc.id);
        return suffix && !/^(?:[a-z]:|[\\/])/i.test(suffix) ? suffix : undefined;
      },
    }));
  }, [documents]);
  const annotationEvidence = (annotation: Annotation) => {
    const documents = latest.current.read().imported;
    if (index.current?.documents !== documents) index.current = { documents, byId: new Map(documents.map(doc => [doc.id, doc])) };
    return describeAnnotation(annotation, index.current.byId.get(annotation.documentId));
  };
  const onSaveAnnotationNote: NonNullable<AnnotationCollectionBindings['onSaveAnnotationNote']> = async input => {
    if (saving.current || !latest.current.canSave() || !input.sources.length || input.sources.length > 200) return false;
    const held = structuredClone(input), keys = new Set(held.sources.map(source => annotationResultKey(source.annotation.documentId, source.annotation.id)));
    if (keys.size !== held.sources.length) return false;
    const sourcesCurrent = () => {
      try {
        const base = latest.current.read();
        const result = queryCommittedAnnotations((base.annotations ?? []).filter(annotation => keys.has(annotationResultKey(annotation.documentId, annotation.id))),
          { scope: held.scope, text: '', status: 'all', limit: 200 }, annotationEvidence);
        return result.rows.length === held.sources.length && held.sources.every(source => result.rows.some(row =>
          row.key === annotationResultKey(source.annotation.documentId, source.annotation.id) && row.fingerprint === JSON.stringify([source.annotation, source.evidence])));
      } catch { return false; }
    };
    if (!sourcesCurrent()) return false;
    saving.current = true;
    try {
      return await latest.current.exclusive(async () => {
        if (!latest.current.canSave() || !sourcesCurrent()) return false;
        const base = latest.current.read();
        const links=await noteSourceLinks(base,held.sources);
        const note: ReaderDocument = { id: `local-${crypto.randomUUID()}`, name: latest.current.t('批注整理笔记.md'), content: held.markdown+links,
          origin: '本地导入', sourceKind: 'untitled', fileKind: 'markdown', encoding: 'utf-8', addedAt: Date.now() };
        await latest.current.storage.saveIfCurrent({ ...base, imported: [...base.imported.filter(doc => doc.origin === '本地导入'), note] },
          () => latest.current.canSave() && base === latest.current.read() && sourcesCurrent());
        latest.current.publish(note);
        return true;
      });
    } catch { return false; }
    finally { saving.current = false; }
  };
  return { collectionDocuments, annotationEvidence, onSaveAnnotationNote };
}
