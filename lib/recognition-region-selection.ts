import {
  validateSourceRegion,
  type SourceRegion,
} from './document-intelligence';
import { originalInverse, type OriginalRasterPage } from './original-source-primitives';
export type ViewportRegion = {
  left: number;
  top: number;
  width: number;
  height: number;
};
/** Restore the same source region after a temporary task view remounts. */
export function recognitionRegionToViewport(raster: OriginalRasterPage, region: SourceRegion): ViewportRegion {
  validateSourceRegion(region, raster.geometry);
  const [a,b,c,d,e,f] = originalInverse(raster.imageToSource);
  const corners = [[region.x,region.y],[region.x+region.width,region.y],
    [region.x,region.y+region.height],[region.x+region.width,region.y+region.height]]
    .map(([x,y])=>({x:(a*x+c*y+e)*100/raster.width,y:(b*x+d*y+f)*100/raster.height}));
  const left=Math.max(0,Math.min(...corners.map(point=>point.x))),top=Math.max(0,Math.min(...corners.map(point=>point.y)));
  return {left,top,width:Math.min(100,Math.max(...corners.map(point=>point.x)))-left,
    height:Math.min(100,Math.max(...corners.map(point=>point.y)))-top};
}
/** Percentages refer to visible pixels, including the actual PDF rotation. */
export function recognitionRegionFromViewport(
  raster: OriginalRasterPage,
  rect: ViewportRegion,
): SourceRegion {
  if (
    !Object.values(rect).every(Number.isFinite) ||
    rect.left < 0 ||
    rect.top < 0 ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    rect.left + rect.width > 100 ||
    rect.top + rect.height > 100
  )
    throw new Error('invalid-original-recognition-region');
  const [a, b, c, d, e, f] = raster.imageToSource;
  const corners = [
    [rect.left, rect.top],
    [rect.left + rect.width, rect.top],
    [rect.left + rect.width, rect.top + rect.height],
    [rect.left, rect.top + rect.height],
  ].map(([x, y]) => {
    const px = (x * raster.width) / 100,
      py = (y * raster.height) / 100;
    return {
      x: Math.max(0, Math.min(raster.geometry.width, a * px + c * py + e)),
      y: Math.max(0, Math.min(raster.geometry.height, b * px + d * py + f)),
    };
  });
  const x = Math.min(...corners.map((value) => value.x)),
    y = Math.min(...corners.map((value) => value.y));
  const region = {
    x,
    y,
    width: Math.max(...corners.map((value) => value.x)) - x,
    height: Math.max(...corners.map((value) => value.y)) - y,
  };
  validateSourceRegion(region, raster.geometry);
  return region;
}
