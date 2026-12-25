import type { RecognitionPage } from '../../lib/document-intelligence';
import type { RecognitionTaskSpec } from '../../lib/recognition-task-store';
import type { RecognitionPageRequest } from '../../lib/recognition-task-runner';

export function taskSpec(): RecognitionTaskSpec {
  return { materialId: 'material-1', source: { sourceId: 'original-1', byteVersion: 'a'.repeat(64), byteLength: 1234 },
    pageCount: 3, selectedPages: [2, 0, 1], optionsVersion: 'local-options-1',
    engines: { ocr: { id: 'fixture-ocr', version: '1', modelVersion: 'fixed-model' } } };
}
export function taskPage(request: RecognitionPageRequest, blank = false): RecognitionPage {
  const { spec, pageIndex, resultId } = request;
  const geometry = { width: 800, height: 1000, unit: 'image-px' as const, origin: 'top-left' as const, rotation: 0 as const };
  const rawText = blank ? '' : `第 ${pageIndex + 1} 页 😀`;
  return { schema: 1, id: resultId, materialId: spec.materialId, source: structuredClone(spec.source), pageIndex, geometry,
    engine: structuredClone(spec.engines.ocr), optionsVersion: spec.optionsVersion, method: 'ocr', state: blank ? 'blank' : 'complete',
    rawText, blocks: blank ? [] : [{ id: 'line-1', kind: 'text', confidence: null, range: { start: 0, length: rawText.length, unit: 'utf16' },
      location: { ...spec.source, pageIndex, geometry } }], diagnostics: [] };
}
