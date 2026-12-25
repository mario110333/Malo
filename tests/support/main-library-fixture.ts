import { structuredSample } from './structured-draft-fixture';
import { hashBytes, type DraftResource } from '../../lib/structured-draft-store';
import { originalRecognitionOptionsVersion } from '../../lib/original-recognition-backend';
import type { ReaderDocument } from '../../lib/documents';
import type { ReaderSnapshot } from '../../lib/reader-storage';

export async function mainLibraryFixture() {
  const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 1000;
  const context = canvas.getContext('2d')!; context.fillStyle = '#fff'; context.fillRect(0,0,800,1000);
  context.fillStyle = '#222'; context.font = '24px Arial'; context.fillText('Malo retained original',20,50);
  const bytes = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!),'image/png'));
  const byteVersion = await hashBytes(bytes);
  const resources:DraftResource[] = ['original-image','owned-image'].map(id => ({ id, role:id === 'original-image' ? 'original' : 'owned', mediaType:'image/png',byteVersion,bytes }));
  const saved = structuredSample(byteVersion,bytes.size), working = structuredClone(saved);
  const table = working.content.blocks[1]; if (table.kind === 'table') table.cells[2].blocks[0] = { ...table.cells[2].blocks[0],kind:'paragraph',text:'未保存人工稿 😀' };
  const source = { sourceId:'source-1',byteVersion,byteLength:bytes.size };
  const options = { preferDigitalText:false,scale:2,rotation:0 as const,maxPixels:4_000_000 };
  const optionsVersion = await originalRecognitionOptionsVersion(options), engine = { id:'fixture-ocr',version:'1',modelVersion:'test-only' };
  const doc:ReaderDocument = { id:'material-1',name:'校订讲义',content:'',origin:'本地导入',addedAt:1,
    structured:{ schema:1,id:'draft-1',materialId:'material-1',revision:2,saved,working,savedAt:1,updatedAt:2 },
    recognition:{ schema:1,options,spec:{ materialId:'material-1',source,pageCount:1,selectedPages:[0],optionsVersion,engines:{ ocr:engine } },
      accepted:[{ schema:1,id:'accepted-1',materialId:'material-1',source,pageIndex:0,geometry:{width:800,height:1000,unit:'image-px',origin:'top-left',rotation:0},engine,optionsVersion,method:'ocr',state:'complete',rawText:'人工校对前',blocks:[],diagnostics:[{code:'fixture-preserved-warning',severity:'warning'}] }] } };
  const snapshot:ReaderSnapshot = { imported:[doc],activeId:doc.id };
  return { snapshot,resources };
}
