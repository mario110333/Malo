import { expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { originalOutlinePdf } from './original-source-fixtures.mjs';
const url = (name: string) => '/@fs/' + resolve(name).replace(/\\/g, '/');
export async function seedOriginalReading(
  page: Page,
  options: { pdf?: number[]; pageCount?: number; story?:boolean; pair?:boolean } = {},
) {
  await page.route('**/__original_reading_seed__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>original reading seed</title>',
    }),
  );
  await page.goto('/__original_reading_seed__');
  const original = await page.evaluate(
    async ({ fixtureUrl, storageUrl, hashUrl, pdf, pageCount, story, pair }) => {
      const { mainLibraryFixture } = (await import(
        /* @vite-ignore */ fixtureUrl
      )) as typeof import('./main-library-fixture');
      const { ReaderStorage } = (await import(
        /* @vite-ignore */ storageUrl
      )) as typeof import('../../lib/reader-storage');
      const { hashBytes } = (await import(
        /* @vite-ignore */ hashUrl
      )) as typeof import('../../lib/structured-draft-store');
      const fixture = await mainLibraryFixture(),
        doc = fixture.snapshot.imported[0];
      const bytes = new Blob([new Uint8Array(pdf)], {
          type: 'application/pdf',
        }),
        byteVersion = await hashBytes(bytes);
      const source = {
        sourceId: 'source-1',
        byteVersion,
        byteLength: bytes.size,
      };
      const geometry = {
        width: 300,
        height: 400,
        unit: 'pdf-pt' as const,
        origin: 'bottom-left' as const,
        rotation: 0 as const,
      };
      for (const snapshot of [
        doc.structured!.saved!,
        doc.structured!.working!,
      ]) {
        snapshot.sources = [{ ...source, resourceId: 'original-image' }];
        const remap = (blocks: typeof snapshot.content.blocks) => {
          for (const block of blocks) {
            block.sources = block.sources.map((location) => ({
              ...location,
              ...source,
              geometry,
            }));
            if (block.kind === 'table')
              block.cells.forEach((cell) => remap(cell.blocks));
          }
        };
        if (story || pair) {
          doc.name='旧车站.pdf';
          const sourceBlock=(id:string,text:string,from:number,done=false)=>({
            id,text,kind:'paragraph' as const, provenance:'recognition' as const,review:done?'reviewed' as const:'unreviewed' as const,
            sources:[{...source,pageIndex:0,geometry,polygon:[{x:14,y:from},{x:265,y:from},{x:265,y:from+29},{x:14,y:from+29}]}],
          });
          snapshot.content.blocks=[
            {...sourceBlock('title','旧车站',365,true),kind:'heading',level:1},
            sourceBlock('one','铁门外的木棉已经开了。门口的旧货摊卖磁带，也有人在这儿修收音机。',314,true),
            sourceBlock('two','清晨六点，钟声在空荡的侯车室里回响。先是很轻的咔嗒，接着才是长长的一声。',254),
            sourceBlock('three','司机的回忆里还有另一个版本。',194),
            sourceBlock('four','广播里报出的地名，至今还写在手绘地图的边缘。',134),
          ];
        }
        remap(snapshot.content.blocks);
      }
      doc.recognition!.spec = {
        ...doc.recognition!.spec,
        source,
        pageCount,
      };
      doc.recognition!.accepted = [];
      fixture.resources[0] = {
        ...fixture.resources[0],
        mediaType: 'application/pdf',
        bytes,
        byteVersion,
      };
      if (pair) {
        doc.structured!.working=null;
        fixture.snapshot.imported.push(...['A','B'].map(id=>({
          id,name:id+'.md',addedAt:2,origin:'本地导入' as const,content:'完整原文',
          draft:'# '+id+' 未存稿\n\n'+Array.from({length:78},(_,i)=>id+' 段落'+i).join('\n\n'),
        })));
        fixture.snapshot.activeId='B';
        fixture.snapshot.tabSession={left:{tabs:[{id:'A'}],current:0},right:{tabs:[{id:'B'}],current:0}};
        fixture.snapshot.comparison={left:'A',right:'B',focus:'right',ratio:56,sync:false,positions:{}};
      }
      const storage = new ReaderStorage();
      await storage.load();
      await storage.saveWithResources(fixture.snapshot, fixture.resources);
      storage.close();
      return doc;
    },
    {
      fixtureUrl: url('tests/support/main-library-fixture.ts'),
      storageUrl: url('lib/reader-storage.ts'),
      hashUrl: url('lib/structured-draft-store.ts'),
      pdf: options.pdf ?? [...originalOutlinePdf()],
      pageCount: options.pageCount ?? 2, story:options.story, pair:options.pair,
    },
  );
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  if (options.pair) return original;
  if (!options.story &&
    (await page.locator('#library-trigger').getAttribute('aria-expanded')) ===
    'true'
  )
    await page.locator('#library-trigger').click();
  await expect(page.locator('.original-page-image img')).toBeVisible();
  await expect(page.locator('.ProseMirror')).toHaveCount(1);
  return original;
}
