import { validateSourceVersion, type SourceVersion } from './document-intelligence';
export type HtmlFormatSource = {
  schema: 1;
  kind: 'html';
  source: SourceVersion & { resourceId: string };
  parserVersion: string;
  resources: { path: string; resourceId: string; byteVersion: string; mediaType: string }[];
  position?: { chapterId: string; utf16Offset: number; quote: string; byteVersion: string };
};
export type PackageFormatSource = Omit<HtmlFormatSource, 'kind' | 'resources'> & {
  kind: 'docx' | 'epub';
  /** Internal ZIP entries stay in the exact original package, not in another resource graph. */
  resources: [];
};
export type FormatSource = HtmlFormatSource | PackageFormatSource;
export const FORMAT_SOURCE_MEDIA_TYPES = {
  html: 'text/html',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  epub: 'application/epub+zip',
} as const;
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function text(value: unknown, max = 200): value is string { return typeof value === 'string' && value.length > 0 && value.length <= max && !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127); }
/** The single admission key for authorized archive paths; never resolve on disk. */
export function htmlResourcePathKey(value: unknown): string {
  if (!text(value, 2048)) throw new Error('invalid-format-resource-path');
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { throw new Error('invalid-format-resource-path'); }
  if (!text(decoded, 2048) || /[\\:?#%]/.test(decoded) || decoded.startsWith('/') || decoded.split('/').some(part => !part || part === '.' || part === '..') || value.split('/').length !== decoded.split('/').length) throw new Error('invalid-format-resource-path');
  return decoded;
}
export function validateHtmlFormatSource(value: unknown): asserts value is HtmlFormatSource {
  validateFormatSource(value);
  if (value.kind !== 'html') throw new Error('invalid-format-source');
}
export function validateFormatSource(value: unknown): asserts value is FormatSource {
  if (!object(value) || value.schema !== 1 || !['html','docx','epub'].includes(String(value.kind)) || !object(value.source) || !text(value.source.resourceId) || !text(value.parserVersion) || !Array.isArray(value.resources) || value.resources.length > 999 || Object.keys(value).some(key => !['schema', 'kind', 'source', 'parserVersion', 'resources', 'position'].includes(key))) throw new Error('invalid-format-source');
  if (value.kind !== 'html' && value.resources.length) throw new Error('invalid-package-format-resources');
  const sourceResourceId = value.source.resourceId;
  validateSourceVersion(value.source);
  const paths = new Set<string>(), ids = new Set([sourceResourceId]);
  for (const resource of value.resources) {
    if (!object(resource) || Object.keys(resource).some(key => !['path', 'resourceId', 'byteVersion', 'mediaType'].includes(key)) || !text(resource.resourceId) || ids.has(resource.resourceId) || typeof resource.byteVersion !== 'string' || !/^[a-f0-9]{64}$/.test(resource.byteVersion) || !text(resource.mediaType)) throw new Error('invalid-format-resource');
    const key = htmlResourcePathKey(resource.path);
    if (paths.has(key)) throw new Error('duplicate-format-resource-path');
    paths.add(key); ids.add(resource.resourceId);
  }
  if (value.position !== undefined) {
    const position = value.position;
    if (!object(position) || Object.keys(position).some(key => !['chapterId', 'utf16Offset', 'quote', 'byteVersion'].includes(key)) || !text(position.chapterId,value.kind === 'html'?200:2048) || !Number.isSafeInteger(position.utf16Offset) || Number(position.utf16Offset) < 0 || typeof position.quote !== 'string' || position.quote.length > 256 || position.byteVersion !== value.source.byteVersion) throw new Error('invalid-format-position');
    if (value.kind !== 'html' && htmlResourcePathKey(position.chapterId) !== position.chapterId) throw new Error('invalid-format-position');
  }
}
