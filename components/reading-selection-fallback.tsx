import { SelectionCopyButton, SelectionExportButton } from './selection-context';
import { copyReadingSelection, selectedMarkdown } from '@/lib/structured-clipboard';
import { SelectionMore } from './reading-selection-format';
import type { PlainBodySelection } from '@/hooks/use-annotations';
import { rangeInput } from '@/lib/ai-structured-source';
import { AI_SELECTION_LIMIT } from '@/lib/ai-service';
import { ANNOTATION_QUOTE_LIMIT } from '@/lib/annotations';
import { AiSelectionButton } from './selection-ai';
import { SelectionBubble } from './workspace-controls';

/** Plain reading text can be copied or sent even when it has no stable annotation anchor. */
export function ReadingSelectionFallback({selection,t}: {
  selection: PlainBodySelection;
  t: (key:string)=>string;
}) {
  const {article,documentId,range,text} = selection;
  const scope = article.closest<HTMLElement>('.compare-pane,.document-panels') ?? article;
  const tooLong = text.length > ANNOTATION_QUOTE_LIMIT;
  return <SelectionBubble className="selection-fallback" label={t('选中文字工具')}>
    <SelectionCopyButton key={documentId} t={t} copy={()=>article.hasAttribute('data-plain-text')
      ? copyReadingSelection(text, range) : navigator.clipboard.writeText(text)}/>
    {text.length <= AI_SELECTION_LIMIT && <AiSelectionButton documentId={documentId} t={t} capture={()=>{
      if(!article.isConnected || !article.contains(range.commonAncestorContainer))return null;
      const input=rangeInput(range,text);
      return {documentId,...input,scope,reason:()=>null,origin:scope.dataset.side==='left'?'正文阅读 · 左侧':scope.dataset.side==='right'?'正文阅读 · 右侧':'正文阅读'};
    }}/>}
    <SelectionMore t={t} text={text} documentId={documentId}>
      <SelectionExportButton menu documentId={documentId} t={t} capture={() => selectedMarkdown(article, range)} />
    </SelectionMore>
    <output>
      <span>{tooLong ? t('选区过长，请分段批注') : t('无法准确定位批注，请重选正文')}</span>
      <span>{tooLong ? t('选区过长，无法批注') : t('无法定位批注')}</span>
    </output>
  </SelectionBubble>;
}
