import type { RecognitionPage, StructuredBlock } from './document-intelligence';
import { originalRegionText } from './original-region-reading';
import { sameGeometry, sameOriginalVersion } from './structured-proofreading';

/** Compare to an already permitted text layer. A difference is a reading aid,
 * never an OCR confidence score, an edit, or a claim that the source is right. */
export function proofreadingDifferences(block: StructuredBlock, page: RecognitionPage) {
  if (block.kind !== 'paragraph' || block.provenance !== 'recognition' ||
      block.review === 'reviewed' || block.sources.length !== 1 ||
      page.state !== 'complete' || page.method !== 'digital-text') return [];
  const location = block.sources[0], points = location.polygon;
  if (!points || points.length !== 4 || !sameOriginalVersion(location,page.source) ||
      location.pageIndex !== page.pageIndex || !sameGeometry(location.geometry,page.geometry)) return [];
  // Use only rectangular, complete associations (no inferred source geometry).
  const xs = [...new Set(points.map(point=>point.x))], ys = [...new Set(points.map(point=>point.y))];
  if (xs.length !== 2 || ys.length !== 2 || points.some((point,i) => {
    const next = points[(i+1)%4];
    return (point.x===next.x)===(point.y===next.y);
  })) return [];
  const sample = originalRegionText(page, {
    x:Math.min(...xs),y:Math.min(...ys),width:Math.abs(xs[1]-xs[0]),height:Math.abs(ys[1]-ys[0]),
  });
  if (sample.partial || !sample.text) return [];
  // Ignore line wrapping between Han characters. Never normalize the original,
  // move offsets after an insertion or underline half of a surrogate pair.
  const source = sample.text.replace(/(?<=\p{Script=Han})\r?\n(?=\p{Script=Han})/gu,'');
  if (source.length !== block.text.length || source.length < 6) return [];
  const offsets:number[] = [];
  for (let i=0; i<source.length; ++i) {
    if (source[i] === block.text[i]) continue;
    if (!/^\p{Script=Han}$/u.test(source[i]) || !/^\p{Script=Han}$/u.test(block.text[i])) return [];
    offsets.push(i);
    if (offsets.length>3 || offsets.length*6>source.length) return [];
  }
  return offsets;
}
