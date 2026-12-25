import { createRoot, type Root } from 'react-dom/client';
import { ExportDialog } from '../../components/export-dialog';
import { exportResourceContext, exportFormatSourceIdentity } from '../../lib/export-snapshot';
import type { ReaderDocument } from '../../lib/documents';
import type { FileBridge } from '../../lib/native-files';
import { createTextAnchor, type Annotation } from '../../lib/annotations';

let mounted: { root: Root; element: HTMLElement } | undefined;
export async function mountHtmlExportHarness(mode: 'native' | 'browser-remembered' | 'browser-selection') {
  mounted?.root.unmount(); mounted?.element.remove();
  // Output boundary only; F separately validates real format-source schemas.
  const doc = { id: 'html-output-dialog', name: '原始页面.html', content: 'FLATTENED_TEXT_MUST_NOT_REPLACE_HTML\nHTML_QUOTE_SELECTED\nHTML_QUOTE_EXCLUDED\nBODY_NOT_SELECTED', origin: '本地导入', addedAt: 1,
    formatSource: { kind: 'html', source: { sourceId: 'original', resourceId: 'original-html', byteVersion: '1'.repeat(64), byteLength: 10 }, resources: [] } } as unknown as ReaderDocument;
  const html = '<!doctype html><html><body><h1>便携原始结构</h1><p><strong>由F准备</strong>，保持本次字节。</p></body></html>';
  const bytes = new Blob([html], { type: 'text/html;charset=utf-8' });
  const digest = await crypto.subtle.digest('SHA-256', await bytes.arrayBuffer());
  const byteVersion = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  const bridge: FileBridge | undefined = mode === 'native' ? { addEventListener: () => {}, removeEventListener: () => {}, postMessage: () => { throw new Error('No native operation belongs to this fixture'); } } : undefined;
  const annotations: Annotation[] = ['SELECTED', 'EXCLUDED'].map((part, index) => {
    const quote = 'HTML_QUOTE_' + part, start = doc.content.indexOf(quote);
    return { id: index ? 'other-note' : 'explicit-selection', documentId: doc.id, anchor: createTextAnchor(doc.content, start, start + quote.length), color: 'yellow', note: index ? 'UNSELECTED_NOTE' : 'SELECTED_NOTE', createdAt: 1 };
  });
  const element = document.body.appendChild(document.createElement('div')), root = createRoot(element); mounted = { root, element };
  root.render(<ExportDialog doc={doc} sourceDocument={doc} annotations={annotations} marks={[]} occupiedPaths={[]} bridge={bridge} t={key => key}
    context={{ taskId: crypto.randomUUID(), documentId: doc.id, side: 'single', scope: { kind: 'document' }, sourceContent: doc.content, resourceContext: exportResourceContext(doc) }}
    initialParameters={mode === 'native' ? undefined : { kind: mode === 'browser-selection' ? 'excerpts' : 'docx', paper: 'A4', margin: 18, landscape: false, pageNumbers: true, headerFooter: false,
      ...(mode === 'browser-selection' ? { annotationIds: ['explicit-selection'] } : {}) }}
    prepareHtmlSource={async () => ({ documentId: doc.id, expectedIdentity: exportFormatSourceIdentity(doc)!, bytes, byteLength: bytes.size, byteVersion, missingResources: [] })}
    onRepair={() => { throw new Error('No repair belongs to this fixture'); }} onClose={() => { root.unmount(); element.remove(); mounted = undefined; }} />);
  return { html, byteVersion, byteLength: bytes.size };
}
