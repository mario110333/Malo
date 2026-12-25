import { createComplexRecognitionIntake, type ComplexRecognitionPackage } from '../../lib/complex-recognition-intake';
import type { ReaderDocument } from '../../lib/documents';
import type { PageGeometry, RecognitionPage, SourceVersion, StructuredBlock } from '../../lib/document-intelligence';
import { originalRecognitionOptionsVersion, type OriginalRecognitionOptions } from '../../lib/original-recognition-backend';
import { recognitionVersionsFixture } from './recognition-versions-fixture';
import { openOriginalSource } from '../../lib/original-source';
import { ReaderStorage } from '../../lib/reader-storage';
import * as backup from '../../lib/library-backup';
import { adaptRapidTableRegion, type RapidTableRegionContext, type RapidTableRegionResult } from '../../lib/rapid-table-result';
import { createLibraryExternalSourceController } from '../../lib/library-external-sources';

// Hand-authored structure contract. It demonstrates editable representation,
// never formula/table model quality or an inference run.
export function contractComplexPage(materialId: string, source: SourceVersion, geometry: PageGeometry, pageIndex: number, optionsVersion: string, options: OriginalRecognitionOptions = {}): RecognitionPage {
  const location = { ...source, geometry: structuredClone(geometry), pageIndex };
  const metadata = { provenance: 'recognition' as const, review: 'unreviewed' as const, sources: [location] };
  const table: StructuredBlock = { ...metadata, id: 'merged-table', kind: 'table', rows: 2, columns: 2, cells: [
    { id: 'heading-cell', row: 0, column: 0, rowSpan: 1, columnSpan: 2, blocks: [{ ...metadata, id: 'heading-text', kind: 'paragraph', text: '合并表格 😀' }] },
    { id: 'left-cell', row: 1, column: 0, rowSpan: 1, columnSpan: 1, blocks: [{ ...metadata, id: 'left-text', kind: 'paragraph', text: '左格' }] },
    { id: 'right-cell', row: 1, column: 1, rowSpan: 1, columnSpan: 1, blocks: [{ ...metadata, id: 'cell-formula', kind: 'formula', latex: 'x^2', display: false }] },
  ] };
  const formula: StructuredBlock = { ...metadata, id: 'formula', kind: 'formula', latex: '\\frac{a}{b}+x^2', display: true };
  const text = '合并表格 😀 左格 x^2\n\\frac{a}{b}+x^2', split = text.indexOf('\n');
  return { schema: 1, id: 'external-input-page-' + pageIndex, materialId, source: structuredClone(source), geometry: structuredClone(geometry), pageIndex,
    ...(options.region ? { region: structuredClone(options.region) } : {}),
    engine: { id: 'hand-authored-structure-contract', version: '1', modelVersion: 'not-a-model-quality-result' }, optionsVersion, method: 'ocr', state: 'complete', rawText: text,
    blocks: [
      { id: table.id, kind: 'table', confidence: null, location, structure: table, range: { start: 0, length: split, unit: 'utf16' } },
      { id: formula.id, kind: 'formula', confidence: null, location, structure: formula, range: { start: split + 1, length: text.length - split - 1, unit: 'utf16' } },
    ], diagnostics: [{ code: 'hand-authored-contract-not-model-quality', severity: 'info' }] };
}
export function packageFile(value: unknown, name = '结构识别规范包.json') { return new File([JSON.stringify(value)], name, { type: 'application/json' }); }
export async function complexRecognitionIntakeFixture(base64: string) {
  const h = await recognitionVersionsFixture(base64);
  const intake = createComplexRecognitionIntake({ get storage() { return h.storage; }, read: h.read,
    publish: doc => h.host.publish(doc, 'recognition'), exclusive: work => h.controller.exclusive(work) });
  const external = createLibraryExternalSourceController({ get storage() { return h.storage; }, read: h.read,
    publish: doc => h.host.publish(doc, 'recognition'), exclusive: work => h.controller.exclusive(work) });
  async function candidate(selectedPages = [1], options: OriginalRecognitionOptions = {}): Promise<ComplexRecognitionPackage> {
    const doc = h.doc(), optionsVersion = await originalRecognitionOptionsVersion(options), spec = structuredClone(doc.recognition!.spec);
    spec.selectedPages = [...selectedPages]; spec.optionsVersion = optionsVersion;
    spec.engines = { ocr: { id: 'hand-authored-structure-contract', version: '1', modelVersion: 'not-a-model-quality-result' } };
    return { schema: 1, spec, options: structuredClone(options), pages: selectedPages.map(index => contractComplexPage(doc.id, spec.source, h.geometries[index], index, optionsVersion, options)) };
  }
  async function manual() {
    await h.controller.run(h.doc().id, [0]); await h.controller.apply(h.doc().id); await h.manual();
  }
  return { ...h, intake, external, candidate, manual, file: packageFile, get storage() { return h.storage; } };
}
export type ComplexRecognitionIntakeFixture = Awaited<ReturnType<typeof complexRecognitionIntakeFixture>>;

type HistoricalRapidObject = { objectId: string; context: RapidTableRegionContext; result: RapidTableRegionResult };
// Conversion is deliberately explicit and outside the intake module. Historical
// genuine model HTML is accepted only in the documented HTML-only mode; bad
// model cell boxes are still exercised against the unchanged strict adapter.
export async function historicalRapidMainLibraryFixture(base64: string, objects: HistoricalRapidObject[]) {
  const databaseName = 'malo-library-test-complex-real-' + crypto.randomUUID(), stores = new Set<ReaderStorage>();
  const reader = (name: string) => { const storage = new ReaderStorage({ databaseName: name, legacyKey: 'unused-' + name }); stores.add(storage); return storage; };
  let storage = reader(databaseName), snapshot = await storage.load(), pending = Promise.resolve();
  const originalBytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  const sourceId = objects[0].context.source.sourceId, opened = await openOriginalSource(new Blob([originalBytes], { type: 'application/pdf' }), { sourceId, name: '冻结真实原件.pdf' });
  let source: SourceVersion, pageCount: number;
  try { source = { ...opened.source }; pageCount = opened.pageCount; }
  finally { await opened.dispose(); }
  const id = 'main-library-frozen-rapid', resourceId = 'frozen-real-original';
  const baseline = { content: { schema: 1 as const, materialId: id, blocks: [{ id: 'manual-saved', kind: 'paragraph' as const, text: '真实模型接入前人工保存稿', provenance: 'manual' as const, review: 'reviewed' as const, sources: [] }] }, sources: [{ ...source, resourceId }], resourceIds: [resourceId] };
  const working = structuredClone(baseline); working.content.blocks[0].text = '人工working必须保留 😀';
  const doc: ReaderDocument = { id, name: '冻结真实原件.pdf', content: '', origin: '本地导入', addedAt: 1,
    structured: { schema: 1, id: 'frozen-rapid-draft', materialId: id, revision: 1, saved: baseline, working, savedAt: 1, updatedAt: 1 } };
  snapshot = { imported: [doc], activeId: id };
  await storage.saveWithResources(snapshot, [{ id: resourceId, role: 'original', mediaType: 'application/pdf', bytes: new Blob([originalBytes], { type: 'application/pdf' }), byteVersion: source.byteVersion }]);
  const intake = createComplexRecognitionIntake({ get storage() { return storage; }, read: () => snapshot,
    publish(value) { snapshot = { ...snapshot, imported: snapshot.imported.map(item => item.id === value.id ? value : item) }; },
    exclusive(work) { const result = pending.then(work); pending = result.then(() => {}, () => {}); return result; } });
  async function candidate(object: HistoricalRapidObject) {
    const options = { preferDigitalText: false, scale: 2, rotation: 0 as const, maxPixels: 16_000_000, region: object.context.region };
    const optionsVersion = await originalRecognitionOptionsVersion(options);
    const page = adaptRapidTableRegion({ html: object.result.html }, { ...object.context, materialId: id, source, optionsVersion });
    page.diagnostics.push({ code: 'historical-model-output-quality-not-passed', severity: 'warning' });
    return { schema: 1 as const, spec: { materialId: id, source, pageCount, selectedPages: [page.pageIndex], optionsVersion, engines: { ocr: page.engine } }, options, pages: [page] };
  }
  return { databaseName, reader, intake, candidate, file: packageFile, backup, objects, source,
    doc: () => snapshot.imported[0], read: () => snapshot, get storage() { return storage; },
    strictErrors() { return objects.map(object => { try { adaptRapidTableRegion(object.result, { ...object.context, materialId: id, source }); return ''; } catch (error) { return (error as Error).message; } }); },
    async reopen() { storage.close(); storage = reader(databaseName); snapshot = await storage.load(); return snapshot; },
    shutdown() { for (const value of stores) value.close(); } };
}
export type HistoricalRapidMainLibraryFixture = Awaited<ReturnType<typeof historicalRapidMainLibraryFixture>>;
