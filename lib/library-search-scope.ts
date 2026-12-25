import type { ReaderDocument } from './documents';
import type { SearchTarget } from './compact-search';
import { structuredFindText } from './structured-find';
import { textDocumentFormat } from './document-text-kind';

// Each document appears in exactly one body coverage category, even when names are searched too.
export function librarySearchScope(filtered:readonly ReaderDocument[],libraryObject:'body'|'filename'|'both') {
  const targets: SearchTarget[] = [];
  const partial:{id:string;name:string}[]=[];
  const omitted: { id: string; name: string; reason: 'epub' | 'draft' | 'unloaded' | 'missing' }[] = [];
  for (const doc of filtered) {
    if (libraryObject !== 'body')
      targets.push({ id: doc.id + ':filename', documentId: doc.id, object: 'filename', text: doc.name });
    if (libraryObject === 'filename') continue;
    const draft = doc.structured?.working ?? doc.structured?.saved;
    const text = draft ? structuredFindText(draft.content).text : doc.draft ?? doc.content;
    const reason = doc.unloaded ? doc.missing ? 'missing' : 'unloaded'
      : doc.formatSource?.kind === 'epub' ? 'epub'
      : (doc.structured||doc.recognition) && (!draft || !text.trim()) ? 'draft' : null;
    if(!reason&&draft&&(doc.recognition||draft.sources.length))partial.push({id:doc.id,name:doc.name});
    if (reason) omitted.push({ id: doc.id, name: doc.name, reason });
    else targets.push({ id: doc.id + ':body', documentId: doc.id, object: 'body', text,
      markdown: !doc.structured && !doc.formatSource && textDocumentFormat(doc) === 'markdown' });
  }
  return { targets, omitted, partial, bodyCount: libraryObject === 'filename' ? 0 : filtered.length - omitted.length - partial.length };
}
