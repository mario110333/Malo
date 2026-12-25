import '@vitejs/plugin-react/preamble';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SelectionAiQuestionPanel } from '../../components/selection-ai-question';
import { captureEvidence, type EvidenceVersion } from '../../lib/selection-ai-evidence';
import type { EvidenceDataRequest, EvidenceQuestionRequest } from '../../lib/selection-ai-question';
import type { MetadataSnapshot, prepareMetadataApproval } from '../../lib/selection-ai-metadata';
import type { FileBridge } from '../../lib/native-files';
import '../../app/globals.css';
import '../../app/interface-refresh.css';
import '../../app/b4-shell.css';
import '../../app/b4-dialogs.css';
import '../../app/theme-colors.css';
import '../../app/malo-frame.css';
import '../../app/malo-question.css';

const texts = ['合同编号 A-001，费用为120元/月。', '补充协议编号 A-001，费用改为150元/月。'];
const evidence = captureEvidence((new URLSearchParams(location.search).has('single') ? texts.slice(0, 1) : texts).map((text, index) => ({
  documentId: `doc-${index}`, title: index ? '补充协议' : '合同', revision: 'saved:7', representation: 'original-text',
  source: { sourceId: `source-${index}`, byteVersion: String(index + 1).repeat(64) },
  coverage: { method: 'retrieval', totalUnits: 10, examinedUnitIds: [`page-${index + 2}`], omitted: ['仅检查命中的文字，图像和其余页面未覆盖'] },
  excerpts: [{ location: { unitId: `page-${index + 2}`, pageIndex: index + 1, blockId: `block-${index}` }, text, start: 0, end: text.length }],
})));
declare global {
  interface Window {
    evidenceFixture: { requests: EvidenceQuestionRequest[]; dataRequests: EvidenceDataRequest[]; locations: unknown[]; notes: string[]; copied: string[];
      metadataApprovals: ReturnType<typeof prepareMetadataApproval>[]; failMetadata: boolean; releaseLate?: () => void };
  }
}
const fixture = { requests: [] as EvidenceQuestionRequest[], dataRequests: [] as EvidenceDataRequest[], locations: [] as unknown[], notes: [] as string[], copied: [] as string[],
  metadataApprovals: [] as ReturnType<typeof prepareMetadataApproval>[], failMetadata: false };
window.evidenceFixture = fixture;
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { fixture.copied.push(value); } } });
function Fixture() {
  const [open, setOpen] = useState(false), [revision, setRevision] = useState('saved:7');
  const [displayName, setDisplayName] = useState('旧标题'), [tags, setTags] = useState(['旧标签']);
  const originalMetadata: MetadataSnapshot = { documentId: 'doc-0', revision: 'saved:7', displayName: '旧标题', tags: ['旧标签'], locked: false };
  const currentVersion = (documentId: string): EvidenceVersion | null => {
    const material = evidence.materials.find(item => item.documentId === documentId);
    return material ? { ...material, revision } : null;
  };
  return <main className="reader-shell" style={{ height: '100vh', background: 'var(--background)', color: 'var(--foreground)' }}>
    <button id="ask-evidence" onClick={() => setOpen(true)}>打开资料问答</button>
    <button onClick={() => setRevision('working:8')}>模拟原稿版本变化</button>
    <output data-testid="library-metadata">{displayName} · {tags.join('、')}</output>
    <SelectionAiQuestionPanel open={open} session={{ id: 'session-1', evidence, anchorId: 'ask-evidence' }} t={text => text}
      currentVersion={currentVersion} onDismiss={() => setOpen(false)} onSettings={() => {}}
      onLocate={target => { fixture.locations.push(target); return true; }}
      onSaveNote={async input => { fixture.notes.push(input.markdown); return true; }}
      originalMetadata={originalMetadata}
      currentMetadata={id => id === 'doc-0' ? { ...originalMetadata, revision, displayName, tags } : null}
      onApplyMetadata={async approval => {
        fixture.metadataApprovals.push(approval);
        if (fixture.failMetadata) return false;
        if (approval.changes.displayName !== undefined) setDisplayName(approval.changes.displayName);
        if (approval.changes.tags !== undefined) setTags(approval.changes.tags);
        return true;
      }}
      onReviewedExtraction={async input => { fixture.notes.push(input.output.markdown); return true; }}
      onExportExtractionCsv={new URLSearchParams(location.search).has('nativeCsv') ? async input => {
        const {saveReviewedCsv}=await import('../../lib/selection-ai-file-output');
        const bridge=(window as Window&{chrome?:{webview?:FileBridge}}).chrome!.webview!;
        return saveReviewedCsv(input,{bridge,document:{id:'doc-0',name:'合同.pdf',filePath:'D:/资料/合同.pdf'},occupiedPaths:()=>['D:/资料/另一篇.md']});
      }:undefined}
      dataTransport={async request => {
        fixture.dataRequests.push(request);
        if (request.question==='网络失败') throw new Error('unknown-outcome');
        if (request.question==='错误表格') return JSON.stringify({fields:[],tables:[{rows:[]}]});
        if (request.question==='等待取消') {
          await new Promise<void>(resolve=>{window.evidenceFixture.releaseLate=resolve;});
          return JSON.stringify({fields:[],tables:[]});
        }
        const citations = [{ fragmentId: 'e1', quote: texts[0] }];
        if (request.task === 'suggest-metadata') return JSON.stringify({ proposals: [
          { id: 'title', field: 'displayName', value: '服务合同', citations },
          { id: 'tags', field: 'tags', value: ['合同'], citations },
          { id: 'date', field: 'date', value: null, citations: [] },
        ] });
        return JSON.stringify({ fields: [
          { id: 'number', label: '编号', candidates: [{ value: 'A-001', unit: null, citations }] },
          { id: 'date', label: '日期', candidates: [{ value: null, unit: null, citations: [], missingReason: '未提供日期' }] },
          ...(request.question.includes('错值') ? [{id:'invalid',label:'错值',candidates:[{value:'12',unit:'元/月',citations}]}] : []),
        ], tables: [{ id: 'costs', title: '合同费用', range: '两段价格文字', columns: [{ id: 'cost', headerPath: ['费用信息', '月费用'] }], rows: [
          { id: 'row-1', cells: [{ columnId: 'cost', candidates: [
            { value: '120', unit: '元/月', citations },
            ...(request.evidence.materials.length > 1 ? [{ value: '150', unit: '元/月', citations: [{ fragmentId: 'e2', quote: texts[1] }] }] : []),
          ] }] },
        ] }] });
      }}
      transport={async (request, signal) => {
        fixture.requests.push(request);
        if (request.question==='错误引用') return JSON.stringify({statements:[{kind:'evidence',text:'无效答复',citations:[{fragmentId:'e1',quote:'伪造原句'}]}],conflicts:[],gaps:[]});
        if (request.question==='网络失败') throw new Error('unknown-outcome');
        if (request.question.includes('等待')) await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        });
        return JSON.stringify({ statements: [{ text: request.question.includes('长结果') ? '这是需要人工核对的长结果。'.repeat(60) : '原合同120元/月，补充协议150元/月；生效时间未覆盖。',
          kind: 'evidence', citations: texts.map((quote, index) => ({ fragmentId: `e${index + 1}`, quote })) },
          ...(request.allowGeneralKnowledge ? [{text:'一般知识示例。', kind:'general-knowledge', citations:[]}] : [])],
          gaps: ['没有提供生效日期。'], conflicts: [{ explanation: '同一编号的金额存在差异，需要核对版本与生效时间。', fragmentIds: ['e1', 'e2'] }] });
      }} />
  </main>;
}
document.documentElement.className = 'theme-light';
const container = document.createElement('div'); document.body.appendChild(container);
createRoot(container).render(<Fixture />);
