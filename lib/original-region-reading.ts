import type { PageGeometry, RecognitionPage, SourceLocation, SourceRegion, SourceVersion } from './document-intelligence';
import { validateSourceRegion } from './document-intelligence';
import type { ViewportRegion } from './recognition-region-selection';

export function regionLocation(source:SourceVersion, pageIndex:number, geometry:PageGeometry, box:SourceRegion): SourceLocation {
  validateSourceRegion(box,geometry);
  const {x,y,width,height}=box;
  return {sourceId:source.sourceId,byteVersion:source.byteVersion,byteLength:source.byteLength,
    pageIndex,geometry:{...geometry},polygon:[{x,y},{x:x+width,y},{x:x+width,y:y+height},{x,y:y+height}]};
}

// Use the permitted page's immutable text ranges. Coordinates stay in source
// units, including rotated PDF pages. A partial run is flagged, never OCR'd.
export function originalRegionText(page:RecognitionPage | undefined, region?:SourceRegion) {
  if (!page || page.state!=='complete' || !region) return {text:'',partial:false};
  const {x,y,width,height}=region;
  const pieces:string[]=[];
  let end=-1, partial=false;
  for (const block of page.blocks) {
    const points=block.location.polygon;
    if (!points?.length || !block.range) continue;
    const left=Math.min(...points.map(p=>p.x)),right=Math.max(...points.map(p=>p.x));
    const top=Math.min(...points.map(p=>p.y)),bottom=Math.max(...points.map(p=>p.y));
    if (right<=x || left>=x+width || bottom<=y || top>=y+height) continue;
    if (left<x || right>x+width || top<y || bottom>y+height) partial=true;
    const {start,length}=block.range;
    if (end>=0 && end<start) {
      const gap=page.rawText.slice(end,start);
      pieces.push(gap.trim() ? '\n' : gap);
    }
    pieces.push(page.rawText.slice(start,start+length));
    end=start+length;
  }
  return {text:pieces.join(''),partial};
}

export function adjustRegion(start:ViewportRegion, handle:string, x0:number, y0:number, x:number, y:number):ViewportRegion {
  if (handle==='move') return {...start,
    left:Math.max(0,Math.min(100-start.width,start.left+x-x0)),top:Math.max(0,Math.min(100-start.height,start.top+y-y0))};
  const fixedX=handle ? start.left+(handle.includes('w') ? start.width : 0) : x0;
  const fixedY=handle ? start.top+(handle.includes('n') ? start.height : 0) : y0;
  return {left:Math.min(fixedX,x),top:Math.min(fixedY,y),width:Math.abs(x-fixedX),height:Math.abs(y-fixedY)};
}
