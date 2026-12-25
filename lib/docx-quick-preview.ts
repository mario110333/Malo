import { DOCX_INTAKE_LIMITS } from './docx-intake';
import type { DocxReading } from './docx-reading';
import { checkedReflowImage } from './html-intake';

/** Safety policy for an eager whole-package view, not a measured performance target. */
export const DOCX_QUICK_PREVIEW_MAX_TOTAL_PIXELS = 40_000_000;
export type DocxQuickPreviewPreparation = Readonly<{
  available: boolean;
  reasons: readonly string[];
  artifact?: Readonly<{ bytes: Blob; byteVersion: string; byteLength: number }>;
}>;
const result = (reasons: Set<string>, artifact?: DocxQuickPreviewPreparation['artifact']): DocxQuickPreviewPreparation => Object.freeze({ available: reasons.size === 0 && !!artifact, reasons: Object.freeze([...reasons]), ...(artifact && !reasons.size ? { artifact: Object.freeze(artifact) } : {}) });

/** Prepare the exact original for the existing source-purpose quick renderer.
 * This never creates an export task, URL, file, renderer or background job.
 * Renderer options must still disable fonts/altChunks/links and show revisions. */
export async function prepareDocxQuickPreview(reading: DocxReading, options: { signal?: AbortSignal; maxTotalPixels?: number } = {}): Promise<DocxQuickPreviewPreparation> {
  const { signal } = options; signal?.throwIfAborted();
  const original = reading.original, source = reading.inspection.source, audit = reading.inspection.quickPreview;
  const reasons = new Set<string>();
  const maxTotalPixels = options.maxTotalPixels ?? DOCX_QUICK_PREVIEW_MAX_TOTAL_PIXELS;
  if (!Number.isSafeInteger(maxTotalPixels) || maxTotalPixels <= 0 || maxTotalPixels > DOCX_QUICK_PREVIEW_MAX_TOTAL_PIXELS) reasons.add('快速版式总图片像素预算无效；只能降低内置安全上限。');
  if (!(original instanceof Blob) || !original.size || original.size > DOCX_INTAKE_LIMITS.sourceBytes || original.size !== source.byteLength ||
      !/^[a-f0-9]{64}$/.test(source.byteVersion) || reading.session.source.byteVersion !== source.byteVersion || reading.session.source.byteLength !== source.byteLength) reasons.add('原始DOCX字节、版本或容量与本次阅读会话不一致。');
  if (!audit?.audited) reasons.add('此原件尚未完成快速版式所需的包内资源审计。');
  else for (const reason of audit.blockedReasons) reasons.add(reason);
  // Refuse incomplete audits before any additional decoding or source allocation.
  if (reasons.size || !audit) return result(reasons);
  if (audit.images.length > DOCX_INTAKE_LIMITS.images) reasons.add('快速版式图片数量超过原预算。');
  let imageBytes = 0;
  const parts = new Set(audit.images.map(image => image.part));
  for (const rel of reading.inspection.relationships) {
    if (rel.type.endsWith('/image') && rel.status === 'internal' && (!rel.part || !parts.has(rel.part))) reasons.add(`快速版式仍有未检查的图片资源（${rel.owner || '包根目录'}）。`);
  }
  for (const image of audit.images) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.mediaType)) reasons.add(`快速版式暂不开放${image.mediaType === 'image/gif' ? 'GIF' : '未知／非栅格'}图片（${image.part}）。`);
    if (image.bytes.size > DOCX_INTAKE_LIMITS.imageBytes || (imageBytes += image.bytes.size) > DOCX_INTAKE_LIMITS.imageTotalBytes) reasons.add('快速版式全部图片容量超过原预算。');
  }
  const verified = new Map(reading.verifiedImageVersions.map(image => [image.byteVersion, image]));
  const initiallyVerified = new Set(verified.keys());
  let totalPixels = 0;
  const pixelCount = (width: number, height: number) => Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 && Number.isSafeInteger(width * height) ? width * height : null;
  // Count each resource conservatively, including different parts with equal bytes.
  // Known geometry can reject the whole view before any additional bitmap is made.
  for (const image of audit.images) {
    const known = verified.get(image.byteVersion); if (!known) continue;
    const pixels = pixelCount(known.width, known.height);
    if (pixels === null) reasons.add('已核图片的尺寸记录无效，请重新打开原件。');
    else totalPixels += pixels;
  }
  if (totalPixels > maxTotalPixels) reasons.add('快速版式全部图片的总像素超过安全预算；可继续使用内容重排。');
  if (reasons.size) return result(reasons);
  // The original is immutable, but verify the snapshot association so a wrongly
  // paired caller record cannot render a different Blob under a trusted hash.
  let version: string;
  try {
    const bytes = await original.arrayBuffer(); signal?.throwIfAborted();
    const hash = await crypto.subtle.digest('SHA-256', bytes); signal?.throwIfAborted();
    version = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    signal?.throwIfAborted(); reasons.add('原始DOCX字节暂时无法核对。'); return result(reasons);
  }
  if (version !== source.byteVersion) { reasons.add('原始DOCX字节已与检查版本失配，请重新打开原件。'); return result(reasons); }
  for (const image of audit.images) {
    signal?.throwIfAborted();
    if (initiallyVerified.has(image.byteVersion)) continue;
    if (totalPixels >= maxTotalPixels) { reasons.add('快速版式全部图片的总像素超过安全预算；未解码后续图片，可继续使用内容重排。'); break; }
    try {
      let known = verified.get(image.byteVersion);
      if (!known) {
        const checked = await checkedReflowImage(image.bytes, signal); signal?.throwIfAborted();
        if (checked.byteVersion !== image.byteVersion || checked.mediaType !== image.mediaType) { reasons.add(`快速版式图片字节版本或类型失配（${image.part}）。`); break; }
        known = { byteVersion: checked.byteVersion, width: checked.width, height: checked.height }; verified.set(known.byteVersion, known);
      }
      const pixels = pixelCount(known.width, known.height);
      if (pixels === null) { reasons.add(`快速版式图片尺寸无效（${image.part}）。`); break; }
      totalPixels += pixels;
      if (totalPixels > maxTotalPixels) { reasons.add('快速版式全部图片的总像素超过安全预算；未解码后续图片，可继续使用内容重排。'); break; }
    } catch {
      signal?.throwIfAborted(); reasons.add(`快速版式图片未通过实际解码／像素预算检查（${image.part}）。`); break;
    }
  }
  signal?.throwIfAborted();
  return result(reasons, { bytes: original, byteVersion: version, byteLength: original.size });
}
