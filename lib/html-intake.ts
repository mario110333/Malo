import { validateHtmlFormatSource, type HtmlFormatSource } from './format-source';
import { hashBytes, type DraftResource } from './structured-draft-store';
import { openOriginalSource } from './original-source';
import type { SourceVersion } from './document-intelligence';
import { decodeHtmlBytes, htmlResourcePath, HTML_READER_MAX_BYTES, HTML_READER_PARSER_VERSION, parseSafeHtml, type SafeHtmlContent, type HtmlResourceReference } from './html-reader-content';

const MAX_RESOURCE_BYTES = 16 * 1024 * 1024, MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export { HTML_FILE_ACCEPT } from './format-reading-file';
export const isHtmlFile = (name: string) => /\.html?$/i.test(name);
export type ReflowImage = { bytes: Blob; width: number; height: number };
/** Only the visible content/position boundary shared by the three real formats. */
export type ReflowReadingSession = {
  source: SourceVersion;
  content: SafeHtmlContent;
  /** Contains only hash-checked owned raster bytes; never an external URL. */
  images: ReadonlyMap<string, ReflowImage>;
};
export type HtmlReaderSession = ReflowReadingSession & { formatSource: HtmlFormatSource; encoding: string };
export type SelectedHtmlResource = { path: string; bytes: Blob };
function resourcePath(reference: HtmlResourceReference): string | null {
  return reference.path ?? (/^data:image\/(?:png|jpeg|webp);base64,/i.test(reference.original) ? `__malo_inline__/${reference.key}` : null);
}
function inlineImage(reference: HtmlResourceReference): Blob | null {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z\d+/=\s]+)$/i.exec(reference.original);
  if (!match) return null;
  const base64 = match[2].replace(/\s/g, '');
  if (base64.length > Math.ceil(MAX_RESOURCE_BYTES / 3) * 4) throw new Error('html-resource-byte-budget');
  const binary = atob(base64), bytes = Uint8Array.from(binary, byte => byte.charCodeAt(0));
  return new Blob([bytes], { type: match[1].toLowerCase() });
}
function missing(content: SafeHtmlContent, path: string) {
  const existing = content.diagnostics.find(item => item.code === 'resource-missing' && item.path === path);
  if (existing) existing.count++;
  else content.diagnostics.push({ code: 'resource-missing', count: 1, path });
}
export async function checkedReflowImage(bytes: Blob, signal?: AbortSignal): Promise<{ mediaType: string; byteVersion: string; bytes: Blob; width: number; height: number }> {
  signal?.throwIfAborted();
  if (!bytes.size || bytes.size > MAX_RESOURCE_BYTES) throw new Error('html-resource-byte-budget');
  const header = new Uint8Array(await bytes.slice(0, 12).arrayBuffer());
  const mediaType = header[0] === 137 && header[1] === 80 && header[2] === 78 && header[3] === 71 ? 'image/png'
    : header[0] === 255 && header[1] === 216 && header[2] === 255 ? 'image/jpeg'
    : String.fromCharCode(...header.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...header.subarray(8, 12)) === 'WEBP' ? 'image/webp' : null;
  if (!mediaType) throw new Error('html-resource-type-blocked');
  const canonical = new Blob([bytes], { type: mediaType });
  const image = await openOriginalSource(canonical, { sourceId: 'html-image-check', name: 'HTML image', maxBytes: MAX_RESOURCE_BYTES, signal });
  try { const geometry = await image.geometry(0); signal?.throwIfAborted(); return { mediaType, byteVersion: image.source.byteVersion, bytes: canonical, width: geometry.width, height: geometry.height }; }
  finally { await image.dispose(); }
}

export async function createHtmlIntake(bytes: Blob, options: {
  sourceId: string; resourceId: string; name: string; selectedResources?: SelectedHtmlResource[]; signal?: AbortSignal;
}): Promise<{ formatSource: HtmlFormatSource; content: string; title: string; resources: DraftResource[]; session: HtmlReaderSession }> {
  options.signal?.throwIfAborted();
  if (!(bytes instanceof Blob) || !bytes.size || bytes.size > HTML_READER_MAX_BYTES || !options.sourceId || !options.resourceId || options.resourceId.length > 120 || (options.selectedResources?.length ?? 0) > 999) throw new Error('invalid-html-intake');
  const decoded = decodeHtmlBytes(new Uint8Array(await bytes.arrayBuffer()));
  const content = parseSafeHtml(decoded.html, { signal: options.signal });
  const byteVersion = await hashBytes(bytes); options.signal?.throwIfAborted();
  const formatSource: HtmlFormatSource = { schema: 1, kind: 'html', source: { sourceId: options.sourceId, resourceId: options.resourceId, byteVersion, byteLength: bytes.size }, parserVersion: HTML_READER_PARSER_VERSION, resources: [] };
  const resources: DraftResource[] = [{ id: options.resourceId, role: 'original', mediaType: 'text/html', byteVersion, bytes }];
  const selected = new Map<string, Blob>();
  for (const resource of options.selectedResources ?? []) {
    const path = htmlResourcePath(resource.path);
    if (!path || path.startsWith('__malo_inline__/') || path !== resource.path || selected.has(path) || !(resource.bytes instanceof Blob)) throw new Error('invalid-html-resource-selection');
    selected.set(path, resource.bytes);
  }
  const images = new Map<string, { bytes: Blob; width: number; height: number }>(), loaded = new Map<string, { bytes: Blob; width: number; height: number }>();
  let total = bytes.size;
  for (const reference of content.resources) {
    options.signal?.throwIfAborted();
    const path = resourcePath(reference); if (!path) continue;
    let image = loaded.get(path);
    if (!image) {
      try {
        const supplied = reference.path ? selected.get(path) : inlineImage(reference);
        if (!supplied) { missing(content, path); continue; }
        if (total + supplied.size > MAX_TOTAL_BYTES) throw new Error('html-total-resource-budget');
        const checked = await checkedReflowImage(supplied, options.signal);
        // A later explicit resource selection must not reuse an old resource
        // ID for different bytes. Preserve prior manifests on reopen.
        const id = `${options.resourceId}-image-${formatSource.resources.length}-${checked.byteVersion}`;
        formatSource.resources.push({ path, resourceId: id, byteVersion: checked.byteVersion, mediaType: checked.mediaType });
        resources.push({ id, role: 'owned', mediaType: checked.mediaType, byteVersion: checked.byteVersion, bytes: checked.bytes });
        image = { bytes: checked.bytes, width: checked.width, height: checked.height }; loaded.set(path, image); total += supplied.size;
      } catch (error) {
        options.signal?.throwIfAborted();
        if (error instanceof Error && ['html-resource-byte-budget', 'html-total-resource-budget'].includes(error.message)) throw error;
        missing(content, path); continue;
      }
    }
    images.set(reference.key, image);
  }
  validateHtmlFormatSource(formatSource);
  options.signal?.throwIfAborted();
  return { formatSource, content: content.text, title: content.title || options.name, resources, session: { source: { ...formatSource.source }, formatSource, content, encoding: decoded.encoding, images } };
}

/** Reopen never trusts persisted sanitized markup, hashes, media types or paths. */
export async function reopenHtml(formatSource: unknown, resources: DraftResource[], options: { signal?: AbortSignal } = {}): Promise<HtmlReaderSession> {
  options.signal?.throwIfAborted(); validateHtmlFormatSource(formatSource);
  if (formatSource.parserVersion !== HTML_READER_PARSER_VERSION) throw new Error('html-parser-version-mismatch');
  if (resources.length > 1000 || new Set(resources.map(item => item.id)).size !== resources.length) throw new Error('invalid-html-resources');
  const original = resources.find(item => item.id === formatSource.source.resourceId);
  if (!original || original.role !== 'original' || original.mediaType !== 'text/html' || original.bytes.size !== formatSource.source.byteLength || original.bytes.size > HTML_READER_MAX_BYTES || original.byteVersion !== formatSource.source.byteVersion || await hashBytes(original.bytes) !== formatSource.source.byteVersion) throw new Error('html-source-changed');
  const decoded = decodeHtmlBytes(new Uint8Array(await original.bytes.arrayBuffer()));
  const content = parseSafeHtml(decoded.html, { signal: options.signal });
  const loaded = new Map<string, { bytes: Blob; width: number; height: number }>(); let total = original.bytes.size;
  for (const manifest of formatSource.resources) {
    if (htmlResourcePath(manifest.path) !== manifest.path) throw new Error('invalid-html-resource-path');
    const resource = resources.find(item => item.id === manifest.resourceId);
    if (!resource || resource.role !== 'owned' || resource.byteVersion !== manifest.byteVersion || resource.mediaType !== manifest.mediaType || total + resource.bytes.size > MAX_TOTAL_BYTES) throw new Error('html-resource-changed');
    const checked = await checkedReflowImage(resource.bytes, options.signal);
    if (checked.byteVersion !== manifest.byteVersion || checked.mediaType !== manifest.mediaType) throw new Error('html-resource-changed');
    total += resource.bytes.size; loaded.set(manifest.path, { bytes: checked.bytes, width: checked.width, height: checked.height });
  }
  const images = new Map<string, { bytes: Blob; width: number; height: number }>();
  for (const reference of content.resources) {
    const path = resourcePath(reference); if (!path) continue;
    const image = loaded.get(path);
    if (image) images.set(reference.key, image); else missing(content, path);
  }
  options.signal?.throwIfAborted();
  return { source: { ...formatSource.source }, formatSource, content, encoding: decoded.encoding, images };
}

/** Each visible view owns its URLs and DOM. No background reader instance. */
export function mountHtmlContent(root: HTMLElement, session: ReflowReadingSession): () => void {
  const fragment = session.content.fragment.cloneNode(true) as DocumentFragment;
  const urls: string[] = [];
  try {
    for (const image of fragment.querySelectorAll<HTMLImageElement>('img[data-malo-resource]')) {
      const owned = session.images.get(image.dataset.maloResource!);
      if (!owned) continue;
      image.width = owned.width; image.height = owned.height;
      const url = URL.createObjectURL(owned.bytes); urls.push(url); image.src = url;
      image.loading = 'lazy'; image.decoding = 'async';
    }
    root.replaceChildren(fragment);
  } catch (error) { urls.forEach(url => URL.revokeObjectURL(url)); throw error; }
  let released = false;
  return () => { if (released) return; released = true; root.replaceChildren(); urls.forEach(url => URL.revokeObjectURL(url)); };
}

/** Prepare a static artifact; the existing output task still owns approval and
 * writing. Missing/blocked resources require an explicit output choice. */
export async function createPortableHtml(session: ReflowReadingSession, options: { allowMissingResources?: boolean; signal?: AbortSignal } = {}): Promise<{ bytes: Blob; missingResources: string[] }> {
  options.signal?.throwIfAborted();
  const root = document.createElement('div'); root.append(session.content.fragment.cloneNode(true));
  const missingResources: string[] = [], encoded = new Map<Blob, string>();
  const budget = 48 * 1024 * 1024;
  let size = new Blob([root.innerHTML]).size + 4096;
  for (const image of root.querySelectorAll<HTMLImageElement>('img[data-malo-resource]')) {
    const key = image.dataset.maloResource!, owned = session.images.get(key);
    if (!owned) {
      const reference = session.content.resources.find(reference => reference.key === key)?.original.slice(0, 200) || key;
      missingResources.push(reference);
      if (options.allowMissingResources) {
        const placeholder = document.createElement('span');
        placeholder.setAttribute('role', 'img');
        placeholder.textContent = `[${image.alt ? image.alt + ' · ' : ''}Missing image: ${reference}]`;
        placeholder.setAttribute('aria-label', placeholder.textContent);
        image.replaceWith(placeholder);
      }
      continue;
    }
    const added = Math.ceil(owned.bytes.size / 3) * 4 + 128;
    if ((size += added) > budget) throw new Error('html-portable-budget');
    let dataUrl = encoded.get(owned.bytes);
    if (!dataUrl) {
      const data = new Uint8Array(await owned.bytes.arrayBuffer()); options.signal?.throwIfAborted();
      let binary = '';
      for (let offset = 0; offset < data.length; offset += 32768) binary += String.fromCharCode(...data.subarray(offset, offset + 32768));
      dataUrl = `data:${owned.bytes.type};base64,${btoa(binary)}`; encoded.set(owned.bytes, dataUrl);
    }
    image.src = dataUrl; image.width = owned.width; image.height = owned.height;
  }
  if (missingResources.length && !options.allowMissingResources) throw new Error('html-portable-missing-resources');
  for (const element of root.querySelectorAll('*')) {
    const nodeId = element.getAttribute('data-malo-node');
    if (nodeId) element.id = nodeId;
    for (const attribute of Array.from(element.attributes)) if (attribute.name.startsWith('data-malo-')) element.removeAttribute(attribute.name);
  }
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const attributes = `${session.content.language ? ` lang="${escape(session.content.language)}"` : ''}${session.content.direction ? ` dir="${session.content.direction}"` : ''}`;
  const html = `<!doctype html><html${attributes}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${escape(session.content.title || 'HTML document')}</title><style>body{max-width:78ch;margin:0 auto;padding:24px;color:#222;background:#fff;font-family:system-ui,sans-serif;line-height:1.75;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse}td,th{padding:6px 10px;border:1px solid #bbb}blockquote{margin-inline:0;padding-inline-start:16px;border-inline-start:2px solid #bbb}</style></head><body>${root.innerHTML}</body></html>`;
  const bytes = new Blob([html], { type: 'text/html;charset=utf-8' });
  if (bytes.size > budget) throw new Error('html-portable-budget');
  options.signal?.throwIfAborted();
  return { bytes, missingResources };
}
