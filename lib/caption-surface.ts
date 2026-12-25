// Windows owns the snap-button hit region. Paint just its part of the 135°
// frame, using the same CSS stops and already-generated grain as the reader.
// No screen or document pixels are read.
export async function captionSurface(rect: DOMRect, scale: number, style: CSSStyleDeclaration, dark: boolean) {
  const left = Math.floor(rect.left * scale), top = Math.floor(rect.top * scale);
  const width = Math.ceil(rect.right * scale) - left, height = Math.ceil(rect.bottom * scale) - top;
  if (width < 1 || height < 1 || width > 512 || height > 512) return;
  const stops = [...style.getPropertyValue('--frame').matchAll(/(#[0-9a-f]{6}|hsl\([^)]+\))\s+([\d.]+)%/gi)];
  const tileFile = style.getPropertyValue('--grain-file').trim();
  const url = /^branding\/frame-\d{3}\.png$/.test(tileFile)
    ? new URL(tileFile,document.baseURI).href
    : style.getPropertyValue('--frame-grain').match(/url\(["']?(blob:[^"')]+)["']?\)/)?.[1];
  const tile = parseFloat(style.getPropertyValue('--grain-size')) * scale;
  if (stops.length !== 4 || !url || !(tile > 0)) return;
  const extent = (window.innerWidth + window.innerHeight) * scale / 2;
  const sheetTop = Math.round(parseFloat(style.getPropertyValue('--cap')) * scale) - top;
  const sheetRight = Math.round((window.innerWidth - parseFloat(style.getPropertyValue('--inset'))) * scale) - left;
  const shadows = style.getPropertyValue('--sheet-shadow');
  const grain = new Image();
  grain.src = url;
  await grain.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return;
  const gradient = ctx.createLinearGradient(-left, -top, extent - left, extent - top);
  for (const [,color,percent] of stops) gradient.addColorStop(Number(percent) / 100, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = dark ? 'screen' : 'multiply';
  ctx.globalAlpha = .05;
  if (dark) ctx.filter = 'contrast(.69)';
  const pattern = ctx.createPattern(grain,'repeat');
  if (!pattern) return;
  pattern.setTransform(new DOMMatrix().translate(-left, -top).scale(tile / grain.width));
  ctx.fillStyle = pattern;
  ctx.fillRect(0,0,width,height);
  // The paper casts its top shadow onto the bottom of the native cutout.
  // Keep the actual sheet outside the patch even at fractional DPI.
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.beginPath();
  ctx.roundRect(-128 * scale, Math.max(height,sheetTop), sheetRight + 128 * scale, 128 * scale, 14 * scale);
  ctx.fillStyle = '#000';
  // The production CSS optimizer can shorten #00000066 to #0006.
  const layers = shadows.matchAll(/0\s+(\d+)px\s+(\d+)px\s+(#[0-9a-f]{3,8}|rgba?\([^)]+\))/gi);
  for (const [,offset,blur,color] of [...layers].reverse()) {
    ctx.shadowColor = color;
    ctx.shadowOffsetY = Number(offset) * scale;
    ctx.shadowBlur = Number(blur) * scale;
    ctx.fill();
  }
  const pixels = ctx.getImageData(0,0,width,height).data;
  // Fixed-size BGRX for GDI. No encoded image file or additional decoder.
  for (let i=0; i<pixels.length; i+=4) {
    const red = pixels[i];
    pixels[i] = pixels[i+2];
    pixels[i+2] = red;
  }
  let bytes = '';
  for (let i=0; i<pixels.length; i+=8192) bytes += String.fromCharCode(...pixels.subarray(i,i+8192));
  return btoa(bytes);
}
