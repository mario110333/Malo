import { test, expect } from '@playwright/test';
import path from 'node:path';
const moduleUrl = (name: string) => '/@fs/' + path.resolve(name).replaceAll('\\', '/');

test('original PDF preparation uses the selected retained source and accepted results, rejects unknown page counts and corrupt originals', async ({ page }) => {
  await page.route('**/__original_pdf_selection__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Original PDF selection</title>' }));
  await page.goto('/__original_pdf_selection__');
  const result = await page.evaluate(async ({ fixtureUrl, adapterUrl }) => {
    const { mainLibraryFixture } = await import(/* @vite-ignore */ fixtureUrl) as typeof import('./support/main-library-fixture');
    const { originalPdfSelection, originalPdfContent, originalPdfHtml } = await import(/* @vite-ignore */ adapterUrl) as typeof import('../lib/original-pdf-export');
    const fixture = await mainLibraryFixture(), doc = fixture.snapshot.imported[0], before = JSON.stringify(doc);
    const selected = originalPdfSelection(doc)!, fingerprint = originalPdfContent(doc);
    const candidatesOnly = structuredClone(doc); candidatesOnly.recognition!.accepted = [];
    const noAccepted = originalPdfSelection(candidatesOnly) === undefined;
    const foreign = structuredClone(doc); foreign.recognition!.accepted[0].source.sourceId = 'foreign';
    const noForeign = originalPdfSelection(foreign) === undefined;
    const old = structuredClone(doc), source = { ...selected.source, sourceId: 'older-source' };
    old.structured!.saved!.sources.push({ ...source, resourceId: selected.resourceId });
    old.structuredView = { schema: 1, materialId: old.id, source, mode: 'proofread', sources: [], selectedBlockId: null,
      locationIndex: null, selection: null, draftScroll: { normal: 0, proofread: 0 }, panel: true, narrowTab: 'original' };
    const noGuessedPages = originalPdfSelection(old) === undefined;
    const changed = structuredClone(doc); changed.recognition!.accepted[0].rawText += ' NEW RECOGNITION';
    const recognitionInvalidates = originalPdfContent(changed) !== fingerprint;
    let hashRejected = false;
    try { await originalPdfHtml(doc, fixture.resources.map(resource => resource.role === 'original' ? { ...resource, bytes: new Blob(['wrong']) } : resource)); }
    catch (error) { hashRejected = error instanceof Error && error.message === 'draft-resource-hash-mismatch'; }
    return { source: selected.source.sourceId, pageCount: selected.pageCount, resultId: selected.results[0].id,
      noAccepted, noForeign, noGuessedPages, recognitionInvalidates, hashRejected, unchanged: before === JSON.stringify(doc) };
  }, { fixtureUrl: moduleUrl('tests/support/main-library-fixture.ts'), adapterUrl: moduleUrl('lib/original-pdf-export.ts') });
  expect(result).toEqual({ source: 'source-1', pageCount: 1, resultId: 'accepted-1', noAccepted: true, noForeign: true,
    noGuessedPages: true, recognitionInvalidates: true, hashRejected: true, unchanged: true });
});
