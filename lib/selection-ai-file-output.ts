import type { EvidenceDataRequest } from './selection-ai-question';
import type { ReaderDocument } from './documents';
import type { FileBridge } from './native-files';
import { hashBytes } from './structured-draft-store';
import { saveBinaryOutput } from './binary-output';

export type ReviewedCsvFileInput = {
  request: EvidenceDataRequest;
  csv: string;
  checkedCount: number;
  signal: AbortSignal;
  current: () => boolean;
  onNativeStart: () => void;
};
export type ReviewedCsvFileResult = 'download-started' | 'saved' | 'cancelled'
  | { outcome: 'review-required'; outputPath?: string | null; recoveryPath?: string | null };
export type ReviewedCsvSource = Readonly<Pick<ReaderDocument, 'id' | 'name' | 'filePath' | 'association' | 'sourceLinks'>>;

function ready(input: ReviewedCsvFileInput) {
  input.signal.throwIfAborted();
  if (!input.current()) throw new Error('extraction-evidence-stale');
}
function validateReview(input: ReviewedCsvFileInput) {
  if (input.request.task !== 'extract-fields' || !Number.isSafeInteger(input.checkedCount) || input.checkedCount < 1 || !input.csv.startsWith('\uFEFF')) throw new Error('invalid-extraction-review');
}

/** Browser delivery reuses the existing download writer. The host must supply its own supported CSV saver. */
export async function downloadReviewedCsv(input: ReviewedCsvFileInput): Promise<ReviewedCsvFileResult> {
  ready(input); validateReview(input);
  if ((window as Window & { chrome?: { webview?: unknown } }).chrome?.webview) throw new Error('csv-native-unavailable');
  const { downloadExport } = await import('./document-export');
  ready(input);
  downloadExport(input.csv, '已核对提取结果.csv', 'text/csv;charset=utf-8');
  return 'download-started';
}

/** Exact reviewed bytes use the shared output protocol, with real source metadata. */
export async function saveReviewedCsv(input: ReviewedCsvFileInput, host: {
  bridge: FileBridge; document: ReviewedCsvSource; occupiedPaths: () => string[];
}): Promise<ReviewedCsvFileResult> {
  ready(input); validateReview(input);
  if (!input.request.evidence.materials.some(material => material.documentId === host.document.id)) throw new Error('extraction-evidence-stale');
  // Capture provenance and bytes before hashing; later UI changes cannot retarget this save.
  const doc = structuredClone({ id: host.document.id, name: '已核对提取结果.csv',
    association: host.document.association, sourceLinks: host.document.sourceLinks });
  const context = { side: 'single' as const, sourcePath: host.document.filePath };
  const bytes = new Blob([input.csv], { type: 'text/csv;charset=utf-8' });
  const byteVersion = await hashBytes(bytes);
  ready(input);
  input.onNativeStart();
  try {
    const result = await saveBinaryOutput(host.bridge, { bytes, byteLength: bytes.size, byteVersion },
      { key: 'csv:' + byteVersion, input: { doc, context }, resources: [] }, host.occupiedPaths,
      input.signal, input.current, 'csv');
    if (result.phase === 'terminal' && result.outcome === 'committed') return 'saved';
    if (result.phase === 'terminal' && result.outcome === 'not-committed') {
      if (result.code === 'cancelled') return 'cancelled';
      throw new Error('csv-not-committed');
    }
    return { outcome: 'review-required', outputPath: result.outputPath, recoveryPath: result.recoveryPath };
  } catch (error) {
    if (error instanceof Error && error.message === 'output-unsupported-format') throw new Error('csv-native-unavailable');
    if (error instanceof Error && error.message === 'export-source-stale') throw new Error('extraction-evidence-stale');
    throw error;
  }
}
