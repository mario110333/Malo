import JSZip from 'jszip';
import type { SourceVersion } from './document-intelligence';

const W = ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'];
const M = ['http://schemas.openxmlformats.org/officeDocument/2006/math', 'http://purl.oclc.org/ooxml/officeDocument/math'];
const R = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'];
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const utf8 = new TextDecoder('utf-8', { fatal: true });

export const DOCX_INTAKE_LIMITS = Object.freeze({
  sourceBytes: 32 * 1024 * 1024, entries: 2048, expandedBytes: 128 * 1024 * 1024,
  entryBytes: 32 * 1024 * 1024, xmlBytes: 8 * 1024 * 1024, imageBytes: 20 * 1024 * 1024,
  imageTotalBytes: 32 * 1024 * 1024, images: 256, xmlNodes: 300_000, depth: 128,
});
export type DocxDiagnostic = Readonly<{ code: string; severity: 'info' | 'warning'; part?: string; path?: string; detail: string }>;
export type DocxRevision = Readonly<{ kind: string; id: string; author: string; date: string }>;
export type DocxRelationship = Readonly<{
  owner: string; id: string; type: string; target: string; part?: string;
  status: 'internal' | 'missing' | 'blocked-external' | 'blocked-unsafe';
}>;
type Position = { part: string; path: string };
type InlineBase = { start: number; length: number; text: string; revisions: readonly DocxRevision[] };
export type DocxInline = Readonly<InlineBase & (
  | { kind: 'text' | 'tab' | 'break' }
  | { kind: 'formula'; formulaId: string }
  | { kind: 'image'; relationshipId: string; resourceId?: string; alt: string; floating: boolean }
  | { kind: 'reference'; referenceKind: 'footnote' | 'endnote' | 'comment'; referenceId: string }
  | { kind: 'marker'; markerKind: string; markerId: string }
  | { kind: 'link-start' | 'link-end'; relationshipId: string; anchor: string }
  | { kind: 'retained'; feature: string; xml: string }
)>;
export type DocxParagraph = Readonly<Position & {
  kind: 'paragraph'; id: string; text: string; range: Readonly<{ start: number; length: number }>;
  styleId?: string; headingLevel?: number; inlines: readonly DocxInline[]; revisions: readonly DocxRevision[];
}>;
export type DocxTable = Readonly<Position & {
  kind: 'table'; id: string; revisions: readonly DocxRevision[];
  rows: readonly Readonly<{ revisions: readonly DocxRevision[]; cells: readonly Readonly<{
    gridSpan: number; verticalMerge?: 'restart' | 'continue'; revisions: readonly DocxRevision[]; blocks: readonly DocxBlock[];
  }>[] }>[];
}>;
export type DocxBlock = DocxParagraph | DocxTable;
export type DocxStory = Readonly<{ kind: 'main' | 'header' | 'footer' | 'footnote' | 'endnote' | 'comment'; part: string; referenceId?: string; author?: string; date?: string; text: string; blocks: readonly DocxBlock[]; paragraphs: readonly DocxParagraph[] }>;
export type DocxFormula = Readonly<Position & { id: string; display: boolean; text: string; omml: string }>;
export type DocxImage = Readonly<{ id: string; part: string; mediaType: string; byteVersion: string; bytes: Blob }>;
export type DocxQuickPreviewAudit = Readonly<{ audited: true; blockedReasons: readonly string[]; images: readonly DocxImage[] }>;
export type DocxInspection = Readonly<{
  engine: 'malo-docx-intake-1'; readOnly: true; source: Readonly<Pick<SourceVersion, 'byteVersion' | 'byteLength'>>;
  mainPart: string; text: string; textPolicy: 'all-revision-runs'; textUnit: 'utf16';
  blocks: readonly DocxBlock[]; paragraphs: readonly DocxParagraph[]; headings: readonly DocxParagraph[];
  stories: readonly DocxStory[]; formulas: readonly DocxFormula[]; images: readonly DocxImage[];
  relationships: readonly DocxRelationship[]; fonts: readonly string[];
  sections: readonly Readonly<Position & { columns: number; pageWidthTwips?: number; pageHeightTwips?: number; landscape: boolean }>[];
  diagnostics: readonly DocxDiagnostic[];
  /** Optional extra audit for the package consumed by the existing quick renderer.
   * Its failures do not change ordinary reflow intake success. */
  quickPreview?: DocxQuickPreviewAudit;
  support: readonly Readonly<{ feature: string; status: 'extracted' | 'detected-only' | 'not-rendered'; detail: string }>[];
}>;
export class DocxIntakeError extends Error {
  constructor(readonly code: string, readonly part?: string) { super(code + (part ? ': ' + part : '')); this.name = 'DocxIntakeError'; }
}
function fail(code: string, part?: string): never { throw new DocxIntakeError(code, part); }
const is = (node: Element, ns: readonly string[], name: string) => ns.includes(node.namespaceURI ?? '') && node.localName === name;
const attr = (node: Element | undefined, name: string, ns = W) => ns.map(space => node?.getAttributeNS(space, name)).find(value => value !== null && value !== undefined) ?? '';
const children = (node: Element, name: string) => Array.from(node.children).filter(child => is(child, W, name));
const first = (node: Element | undefined, name: string) => node && children(node, name)[0];
const revisionNames = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'pPrChange', 'rPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'sectPrChange', 'cellIns', 'cellDel', 'cellMerge']);
const revision = (node: Element): DocxRevision => ({ kind: node.localName, id: attr(node, 'id'), author: attr(node, 'author'), date: attr(node, 'date') });

/** ZIP names are package identities, never file-system paths. Reject aliases before JSZip sanitizes them. */
function packagePath(value: string, directory = false): boolean {
  const path = directory && value.endsWith('/') ? value.slice(0, -1) : value;
  return !!path && path.length <= 1024 && !Array.from(path).some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) && !/[\\:%?#]/.test(path) && !path.startsWith('/') &&
    path.split('/').every(segment => !!segment && segment !== '.' && segment !== '..');
}
type Entry = { size: number; compressed: number; crc: number; directory: boolean };
/** Classic single-disk ZIP only. Public central-directory sizes bound work before any inflation. */
function zipDirectory(bytes: Uint8Array, signal?: AbortSignal): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), size = bytes.length;
  const u16 = (at: number) => view.getUint16(at, true), u32 = (at: number) => view.getUint32(at, true);
  let end = -1;
  for (let at = size - 22; at >= Math.max(0, size - 65557); at--) {
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === size) { end = at; break; }
  }
  if (end < 0) fail('docx-invalid-zip');
  const count = u16(end + 10), length = u32(end + 12), start = u32(end + 16);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || count === 65535 || length === 0xffffffff || start === 0xffffffff) fail('docx-unsupported-zip');
  if (count > DOCX_INTAKE_LIMITS.entries) fail('docx-entry-budget');
  if (start + length !== end) fail('docx-invalid-zip');
  const entries = new Map<string, Entry>(), ranges: { start: number; end: number }[] = [];
  let at = start, expanded = 0;
  for (let index = 0; index < count; index++) {
    signal?.throwIfAborted();
    if (at + 46 > end || u32(at) !== 0x02014b50) fail('docx-invalid-zip');
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16), compressed = u32(at + 20), unpacked = u32(at + 24);
    const nameLength = u16(at + 28), extra = u16(at + 30), comment = u16(at + 32), local = u32(at + 42);
    const next = at + 46 + nameLength + extra + comment;
    if (next > end || u16(at + 34) || compressed === 0xffffffff || unpacked === 0xffffffff || local === 0xffffffff) fail('docx-unsupported-zip');
    if ((flags & 1) || ![0, 8].includes(method)) fail('docx-unsupported-zip');
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    if (!(flags & 0x800) && nameBytes.some(byte => byte > 127)) fail('docx-unsupported-zip-name');
    let name: string;
    try { name = utf8.decode(nameBytes); } catch { fail('docx-invalid-zip-name'); }
    for (let cursor = at + 46 + nameLength; cursor < at + 46 + nameLength + extra;) {
      if (cursor + 4 > at + 46 + nameLength + extra) fail('docx-invalid-zip', name);
      const type = u16(cursor), fieldLength = u16(cursor + 2), fieldEnd = cursor + 4 + fieldLength;
      if (fieldEnd > at + 46 + nameLength + extra) fail('docx-invalid-zip', name);
      if (type === 1) fail('docx-unsupported-zip', name);
      if (type === 0x7075) {
        // Unicode Path extra fields must not replace the identity validated above.
        if (fieldLength < 5) fail('docx-invalid-zip', name);
        try { if (utf8.decode(bytes.subarray(cursor + 9, fieldEnd)) !== name) fail('docx-unsafe-zip-path', name); }
        catch (error) { if (error instanceof DocxIntakeError) throw error; fail('docx-invalid-zip-name', name); }
      }
      cursor = fieldEnd;
    }
    const directory = name.endsWith('/');
    if (!packagePath(name, directory) || entries.has(name) || entries.has(directory ? name.slice(0, -1) : name + '/')) fail('docx-unsafe-zip-path', name);
    if (unpacked > DOCX_INTAKE_LIMITS.entryBytes || (expanded += unpacked) > DOCX_INTAKE_LIMITS.expandedBytes) fail('docx-expanded-budget', name);
    if (local + 30 > start || u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method) fail('docx-invalid-zip', name);
    const localName = u16(local + 26), localExtra = u16(local + 28), data = local + 30 + localName + localExtra;
    if (localName !== nameLength || data + compressed > start || !nameBytes.every((byte, i) => byte === bytes[local + 30 + i])) fail('docx-invalid-zip', name);
    if (!(flags & 8) && (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== unpacked)) fail('docx-invalid-zip', name);
    ranges.push({ start: local, end: data + compressed });
    entries.set(name, { size: unpacked, compressed, crc, directory }); at = next;
  }
  if (at !== end) fail('docx-invalid-zip');
  ranges.sort((a, b) => a.start - b.start);
  if (ranges.some((range, i) => i > 0 && range.start < ranges[i - 1].end)) fail('docx-overlapping-zip-entries');
  return entries;
}
const crcTable = Array.from({ length: 256 }, (_, value) => {
  let crc = value; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; return crc >>> 0;
});
function readEntry(zip: JSZip, name: string, entry: Entry, max: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted();
  if (entry.size > max) fail('docx-part-budget', name);
  const file = zip.file(name); if (!file) fail('docx-missing-part', name);
  return new Promise((resolve, reject) => {
    // Public JSZip API; the bundled JSZipObject declaration omits this method.
    const streamingFile = file as JSZip.JSZipObject & { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> };
    const chunks: Uint8Array[] = [], stream = streamingFile.internalStream('uint8array');
    let length = 0, crc = 0xffffffff, settled = false;
    const stop = (error: unknown) => { if (settled) return; settled = true; stream.pause(); signal?.removeEventListener('abort', abort); reject(error); };
    const abort = () => stop(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    stream.on('data', chunk => {
      if (settled) return;
      if ((length += chunk.length) > max || length > entry.size) { stop(new DocxIntakeError('docx-part-budget', name)); return; }
      for (const byte of chunk) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
      chunks.push(chunk);
    });
    stream.on('error', () => stop(new DocxIntakeError('docx-corrupt-part', name)));
    stream.on('end', () => {
      if (settled) return;
      if (length !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) { stop(new DocxIntakeError('docx-corrupt-part', name)); return; }
      settled = true; signal?.removeEventListener('abort', abort);
      const result = new Uint8Array(length); let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      resolve(result);
    });
    if (signal?.aborted) abort(); else stream.resume();
  });
}
function relationshipTarget(owner: string, target: string): string | undefined {
  let value: string;
  try { value = decodeURIComponent(target); } catch { return; }
  if (!value || Array.from(value).some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) || /[\\:%?#]/.test(value) || value.startsWith('//')) return;
  const segments = value.startsWith('/') ? [] : owner.split('/').slice(0, -1);
  for (const segment of value.replace(/^\//, '').split('/')) {
    if (segment === '..') { if (!segments.length) return; segments.pop(); }
    else if (segment !== '.') { if (!segment) return; segments.push(segment); }
  }
  const result = segments.join('/'); return packagePath(result) ? result : undefined;
}
function relationshipOwner(part: string): string | undefined {
  if (part === '_rels/.rels') return '';
  const match = /^(.*\/)?_rels\/([^/]+)\.rels$/.exec(part);
  return match ? (match[1] ?? '') + match[2] : undefined;
}
const officeRelation = (value: DocxRelationship, kind: string) => R.some(ns => value.type === ns + '/' + kind);
const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !(value instanceof Blob)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
};
const support: DocxInspection['support'] = [
  { feature: 'paragraphs-headings-tables', status: 'extracted', detail: '按包内顺序提取；嵌套表及合并标志保留，不计算分页。' },
  { feature: 'native-formulas', status: 'extracted', detail: '保留OMML原XML与有序数学文字；未转换成LaTeX、MathML或精确视觉。' },
  { feature: 'revisions', status: 'extracted', detail: '保留插入、删除、移动及属性修订标记；text包含观察到的全部修订文字，不代表接受后正文。' },
  { feature: 'comments-notes', status: 'extracted', detail: '分离正文与批注／脚尾注，保留引用ID；无审阅界面或写回。' },
  { feature: 'sections-columns-headers-footers', status: 'extracted', detail: '提取分节、分栏声明和页眉脚独立内容；未实施版式。' },
  { feature: 'floating-objects', status: 'detected-only', detail: '识别浮动图片与文本框；保留文本框XML，不保证锚定位置、环绕或对象完整性。' },
  { feature: 'fonts-pagination-original-layout', status: 'not-rendered', detail: '只登记字体名称；不加载嵌入字体，不推定替代字体或原页码；需受控本地Word增强实证。' },
];

function imageMediaType(data: Uint8Array): string {
  const prefix = (...values: number[]) => values.every((value, index) => data[index] === value);
  return prefix(137, 80, 78, 71, 13, 10, 26, 10) ? 'image/png' : prefix(255, 216, 255) ? 'image/jpeg' :
    prefix(71, 73, 70, 56) ? 'image/gif' : prefix(82, 73, 70, 70) && data[8] === 87 && data[9] === 69 && data[10] === 66 && data[11] === 80 ? 'image/webp' : '';
}

/** Inspect exact DOCX bytes without rendering, network/file access, mutation, or object URLs. */
export async function inspectDocx(bytes: Blob, options: { signal?: AbortSignal; auditQuickPreview?: boolean } = {}): Promise<DocxInspection> {
  const { signal } = options; signal?.throwIfAborted();
  if (!(bytes instanceof Blob) || bytes.size > DOCX_INTAKE_LIMITS.sourceBytes) fail('docx-source-budget');
  const input = new Uint8Array(await bytes.arrayBuffer()); signal?.throwIfAborted();
  const entries = zipDirectory(input, signal);
  const hash = await crypto.subtle.digest('SHA-256', input); signal?.throwIfAborted();
  const byteVersion = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(input, { createFolders: false, checkCRC32: false }); } catch { signal?.throwIfAborted(); fail('docx-invalid-zip'); }
  signal?.throwIfAborted();
  // JSZip may use Unicode extra fields. An identity mismatch is rejected, not silently normalized.
  if (Object.keys(zip.files).length !== entries.size) fail('docx-unsafe-zip-path');
  for (const [name, file] of Object.entries(zip.files)) {
    if (!entries.has(name) || file.dir !== entries.get(name)!.directory || (file.unsafeOriginalName !== undefined && file.unsafeOriginalName !== name)) fail('docx-unsafe-zip-path', name);
  }
  const diagnostics: DocxDiagnostic[] = [], relationships: DocxRelationship[] = [], cache = new Map<string, Document>();
  const diagnosticKeys = new Set<string>();
  const warn = (code: string, detail: string, part?: string, path?: string) => {
    // Keep a representative location per kind/part; hostile markup cannot grow a warning per run.
    const key = code + '\n' + (part ?? ''); if (diagnosticKeys.has(key)) return;
    diagnosticKeys.add(key); diagnostics.push({ code, severity: 'warning', detail, part, path });
  };
  let nodeCount = 0;
  async function xml(part: string): Promise<Document> {
    signal?.throwIfAborted(); const cached = cache.get(part); if (cached) return cached;
    const entry = entries.get(part); if (!entry || entry.directory) fail('docx-missing-part', part);
    const data = await readEntry(zip, part, entry, DOCX_INTAKE_LIMITS.xmlBytes, signal); signal?.throwIfAborted();
    let text: string;
    try {
      // XML permits UTF-16; DOMParser receives decoded text, never an external entity resolver.
      text = data[0] === 0xff && data[1] === 0xfe ? new TextDecoder('utf-16le', { fatal: true }).decode(data) :
        data[0] === 0xfe && data[1] === 0xff ? new TextDecoder('utf-16be', { fatal: true }).decode(data) : utf8.decode(data);
    } catch { fail('docx-invalid-xml-encoding', part); }
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) fail('docx-unsafe-xml', part);
    if (typeof DOMParser === 'undefined') fail('docx-dom-parser-unavailable', part);
    const parsed = new DOMParser().parseFromString(text, 'application/xml');
    if (parsed.getElementsByTagName('parsererror').length) fail('docx-invalid-xml', part);
    const pending: { node: Element; depth: number }[] = [{ node: parsed.documentElement, depth: 0 }];
    while (pending.length) {
      const current = pending.pop()!;
      if (++nodeCount > DOCX_INTAKE_LIMITS.xmlNodes || current.depth > DOCX_INTAKE_LIMITS.depth) fail('docx-xml-complexity-budget', part);
      for (const child of Array.from(current.node.children)) pending.push({ node: child, depth: current.depth + 1 });
    }
    cache.set(part, parsed); return parsed;
  }
  const types = await xml('[Content_Types].xml');
  if (types.documentElement.namespaceURI !== CT || types.documentElement.localName !== 'Types') fail('docx-invalid-content-types');
  const defaults = new Map<string, string>(), overrides = new Map<string, string>();
  for (const node of Array.from(types.documentElement.children)) {
    if (node.namespaceURI !== CT) continue;
    if (node.localName === 'Default') { const key = (node.getAttribute('Extension') ?? '').toLowerCase(); if (defaults.has(key)) fail('docx-invalid-content-types'); defaults.set(key, node.getAttribute('ContentType') ?? ''); }
    if (node.localName === 'Override') {
      const name = relationshipTarget('', node.getAttribute('PartName') ?? '');
      if (!name || overrides.has(name)) fail('docx-invalid-content-types'); overrides.set(name, node.getAttribute('ContentType') ?? '');
    }
  }
  const contentType = (part: string) => overrides.get(part) ?? defaults.get(part.split('.').at(-1)!.toLowerCase()) ?? '';
  for (const [part] of entries) {
    const owner = relationshipOwner(part); if (owner === undefined) continue;
    const parsed = await xml(part);
    if (parsed.documentElement.namespaceURI !== REL || parsed.documentElement.localName !== 'Relationships') fail('docx-invalid-relationships', part);
    const ids = new Set<string>();
    for (const node of Array.from(parsed.documentElement.children)) {
      if (node.namespaceURI !== REL || node.localName !== 'Relationship') continue;
      const id = node.getAttribute('Id') ?? '', type = node.getAttribute('Type') ?? '', target = node.getAttribute('Target') ?? '', mode = node.getAttribute('TargetMode');
      if (!id || ids.has(id) || !type || !target || (mode && !['External', 'Internal'].includes(mode))) fail('docx-invalid-relationships', part);
      ids.add(id);
      const resolved = mode === 'External' ? undefined : relationshipTarget(owner, target);
      const status = mode === 'External' ? 'blocked-external' : !resolved ? 'blocked-unsafe' : !entries.has(resolved) ? 'missing' : 'internal';
      relationships.push({ owner, id, type, target, part: resolved, status });
      if (status !== 'internal') warn('relationship-' + status, status === 'blocked-external' ? '外部关系仅登记，未发送网络或文件请求。' : '此关系不可用于读取资源。', owner);
    }
  }
  const mains = relationships.filter(value => value.owner === '' && officeRelation(value, 'officeDocument'));
  if (mains.length !== 1 || mains[0].status !== 'internal') fail('docx-missing-main-part');
  const mainPart = mains[0].part!;
  if (contentType(mainPart) !== MAIN_TYPE) fail('docx-unsupported-document-type', mainPart);
  const related = (owner: string, kind: string) => relationships.filter(value => value.owner === owner && officeRelation(value, kind) && value.status === 'internal');
  const main = await xml(mainPart);
  if (!is(main.documentElement, W, 'document')) fail('docx-invalid-document', mainPart);
  const body = first(main.documentElement, 'body'); if (!body) fail('docx-missing-body', mainPart);
  for (const name of entries.keys()) if (/\/(?:embeddings|activeX)\/|vbaProject\.bin$/i.test(name)) warn('active-content-blocked', '宏、OLE及活动对象不执行、不解包为可执行资源。', name);
  const styles = new Map<string, { basedOn: string; outline?: number }>();
  for (const rel of related(mainPart, 'styles')) {
    const document = await xml(rel.part!);
    if (!is(document.documentElement, W, 'styles')) fail('docx-invalid-styles', rel.part!);
    for (const node of children(document.documentElement, 'style')) {
      const styleId = attr(node, 'styleId'), outline = first(first(node, 'pPr'), 'outlineLvl'), value = outline ? Number(attr(outline, 'val')) : NaN;
      styles.set(styleId, { basedOn: attr(first(node, 'basedOn'), 'val'), outline: Number.isInteger(value) && value >= 0 && value <= 9 ? value : undefined });
    }
  }
  const headingLevels = new Map<string, number | undefined>();
  function heading(styleId: string): number | undefined {
    const seen = new Set<string>(); let current = styleId, result: number | undefined;
    while (current && !seen.has(current)) {
      if (headingLevels.has(current)) { result = headingLevels.get(current); break; }
      seen.add(current); const style = styles.get(current);
      // 9 explicitly means body text and stops inheritance; it is not an absent property.
      if (style?.outline !== undefined) { result = style.outline === 9 ? undefined : style.outline + 1; break; }
      current = style?.basedOn ?? '';
    }
    for (const id of seen) headingLevels.set(id, result); return result;
  }
  const formulas: DocxFormula[] = [], imageParts = new Set<string>(), fonts = new Set<string>(), sections: DocxInspection['sections'][number][] = [];
  const serializer = new XMLSerializer();
  const descendants = (root: Element, ns: readonly string[], name: string) => Array.from(root.getElementsByTagName('*')).filter(node => is(node, ns, name));
  const rawText = (root: Element) => Array.from(root.getElementsByTagName('*')).filter(node => is(node, W, 't') || is(node, W, 'delText') || is(node, M, 't')).map(node => node.textContent ?? '').join('');
  function story(root: Element, part: string, kind: DocxStory['kind'], referenceId?: string): DocxStory {
    const paragraphs: DocxParagraph[] = []; let offset = 0;
    const propertiesRevisions = (node: Element) => Array.from(node.getElementsByTagName('*')).filter(child => W.includes(child.namespaceURI ?? '') && revisionNames.has(child.localName)).map(revision);
    function blocks(parent: Element, path: string, inherited: readonly DocxRevision[] = []): DocxBlock[] {
      const result: DocxBlock[] = [];
      Array.from(parent.children).forEach((node, index) => {
        signal?.throwIfAborted(); const position = path + '/' + index + ':' + node.localName;
        if (is(node, W, 'p')) {
          const pPr = first(node, 'pPr'), styleId = attr(first(pPr, 'pStyle'), 'val');
          const outline = first(pPr, 'outlineLvl'), level = outline ? Number(attr(outline, 'val')) : NaN;
          // MS-OI29500 2.1.51: Word assigns Heading1..Heading9 their built-in
          // outline level even when outlineLvl is omitted or conflicts. This is
          // an exact applied paragraph style ID rule, never a display-name/font heuristic.
          const wordHeading = /^Heading([1-9])$/.exec(styleId);
          const headingLevel = wordHeading ? Number(wordHeading[1]) : Number.isInteger(level) ? level >= 0 && level <= 8 ? level + 1 : undefined : heading(styleId);
          if (wordHeading) warn('word-built-in-heading', '按Microsoft Word精确内建段落样式ID Heading1—Heading9识别标题；不是按样式显示名或字号推断。', part, position);
          const inlines: DocxInline[] = []; let text = '';
          const revisions = [...inherited, ...(pPr ? propertiesRevisions(pPr) : [])];
          const add = (value: Omit<InlineBase, 'start' | 'length' | 'revisions'> & Record<string, unknown>, marks: readonly DocxRevision[]) => {
            inlines.push({ ...value, start: text.length, length: value.text.length, revisions: marks } as DocxInline); text += value.text;
          };
          function inline(current: Element, inlinePath: string, marks: readonly DocxRevision[]) {
            signal?.throwIfAborted();
            if (current.localName === 'AlternateContent' && current.namespaceURI === 'http://schemas.openxmlformats.org/markup-compatibility/2006') {
              const fallback = Array.from(current.children).find(child => child.localName === 'Fallback');
              add({ kind: 'retained', feature: 'alternate-content', text: fallback ? rawText(fallback) : '', xml: serializer.serializeToString(current) }, marks);
              warn('alternate-content-retained', '替代内容保留XML；仅提取已存储的Fallback文字，避免Choice/Fallback重复。', part, inlinePath); return;
            }
            if (W.includes(current.namespaceURI ?? '') && revisionNames.has(current.localName)) {
              const next = [...marks, revision(current)]; Array.from(current.children).forEach((child, i) => inline(child, inlinePath + '/' + i + ':' + child.localName, next)); return;
            }
            if (is(current, W, 'pPr') || is(current, W, 'rPr')) return;
            if (is(current, W, 'r')) {
              const runPr = first(current, 'rPr'), next = [...marks, ...(runPr ? propertiesRevisions(runPr) : [])];
              Array.from(current.children).forEach((child, i) => inline(child, inlinePath + '/' + i + ':' + child.localName, next)); return;
            }
            if (is(current, W, 'hyperlink')) {
              const relationshipId = attr(current, 'id', R), anchor = attr(current, 'anchor');
              add({ kind: 'link-start', text: '', relationshipId, anchor }, marks);
              Array.from(current.children).forEach((child, i) => inline(child, inlinePath + '/' + i + ':' + child.localName, marks));
              add({ kind: 'link-end', text: '', relationshipId, anchor }, marks); return;
            }
            if (is(current, W, 't') || is(current, W, 'delText')) { add({ kind: 'text', text: current.textContent ?? '' }, marks); return; }
            if (is(current, W, 'tab') || is(current, W, 'ptab')) { add({ kind: 'tab', text: '\t' }, marks); return; }
            if (is(current, W, 'br') || is(current, W, 'cr')) { add({ kind: 'break', text: '\n' }, marks); return; }
            if (is(current, W, 'softHyphen') || is(current, W, 'noBreakHyphen')) { add({ kind: 'text', text: current.localName === 'softHyphen' ? '\u00ad' : '\u2011' }, marks); return; }
            if (is(current, W, 'sym')) { add({ kind: 'retained', text: '\ufffc', feature: 'font-symbol', xml: serializer.serializeToString(current) }, marks); warn('font-symbol-retained', '字体符号未猜测为Unicode字符，保留对象与XML。', part, inlinePath); return; }
            if (is(current, M, 'oMath')) {
              const id = part + '#' + inlinePath, value = descendants(current, M, 't').map(node => node.textContent ?? '').join('');
              formulas.push({ id, part, path: inlinePath, display: !!current.parentElement && is(current.parentElement, M, 'oMathPara'), text: value, omml: serializer.serializeToString(current) });
              add({ kind: 'formula', text: value || '\ufffc', formulaId: id }, marks); return;
            }
            if (is(current, W, 'txbxContent') || is(current, W, 'object') || is(current, W, 'altChunk')) {
              const feature = current.localName; add({ kind: 'retained', feature, text: rawText(current), xml: serializer.serializeToString(current) }, marks);
              warn('retained-' + feature, '对象仅保留内容与XML，不执行或推定原版式。', part, inlinePath); return;
            }
            if (['footnoteReference', 'endnoteReference', 'commentReference'].some(name => is(current, W, name))) {
              add({ kind: 'reference', text: '', referenceKind: current.localName.replace('Reference', ''), referenceId: attr(current, 'id') }, marks); return;
            }
            if (['commentRangeStart', 'commentRangeEnd', 'bookmarkStart', 'bookmarkEnd'].some(name => is(current, W, name))) {
              add({ kind: 'marker', text: '', markerKind: current.localName, markerId: attr(current, 'id') }, marks); return;
            }
            if (current.localName === 'blip' && /drawingml\/(?:2006\/)?main$/.test(current.namespaceURI ?? '')) {
              const relationshipId = attr(current, 'embed', R) || attr(current, 'link', R), rel = relationships.find(item => item.owner === part && item.id === relationshipId);
              let ancestor: Element | null = current, floating = false, alt = '';
              while (ancestor && ancestor !== node) {
                if (ancestor.localName === 'anchor') floating = true;
                const props = Array.from(ancestor.children).find(child => child.localName === 'docPr');
                if (props) alt ||= props.getAttribute('descr') || props.getAttribute('title') || '';
                ancestor = ancestor.parentElement;
              }
              const resourcePart = rel && rel.status === 'internal' && officeRelation(rel, 'image') ? rel.part : undefined;
              if (resourcePart) imageParts.add(resourcePart); else warn('image-unavailable', '图片关系不可安全读取，保留占位与替代文字。', part, inlinePath);
              add({ kind: 'image', text: '\ufffc', relationshipId, resourceId: resourcePart ? 'docx:' + byteVersion + ':' + resourcePart : undefined, alt, floating }, marks); return;
            }
            if (is(current, W, 'instrText') || is(current, W, 'fldChar')) { warn('field-result-only', '域指令不执行，仅提取已存储的结果文字。', part, inlinePath); return; }
            if (is(current, W, 'fldSimple')) warn('field-result-only', '域指令不执行，仅提取已存储的结果文字。', part, inlinePath);
            Array.from(current.children).forEach((child, i) => inline(child, inlinePath + '/' + i + ':' + child.localName, marks));
          }
          Array.from(node.children).forEach((child, i) => inline(child, position + '/' + i + ':' + child.localName, revisions));
          if (paragraphs.length) offset++;
          const paragraph: DocxParagraph = { kind: 'paragraph', id: part + '#' + position, part, path: position, text, range: { start: offset, length: text.length }, styleId: styleId || undefined, headingLevel, inlines, revisions };
          offset += text.length;
          paragraphs.push(paragraph); result.push(paragraph);
        } else if (is(node, W, 'tbl')) {
          const pr = first(node, 'tblPr'), revisions = [...inherited, ...(pr ? propertiesRevisions(pr) : [])];
          if (Array.from(node.children).some(child => !['tblPr', 'tblGrid', 'tr'].some(name => is(child, W, name)))) warn('table-structure-partial', '表格含未展开的行包装或其他构造，未宣称完整表内容。', part, position);
          const rows = children(node, 'tr').map((row, rowIndex) => {
            const trPr = first(row, 'trPr'), rowMarks = [...revisions, ...(trPr ? propertiesRevisions(trPr) : [])];
            if (Array.from(row.children).some(child => !['trPr', 'tc'].some(name => is(child, W, name)))) warn('table-structure-partial', '表行含未展开的单元格包装或其他构造。', part, position);
            return { revisions: rowMarks, cells: children(row, 'tc').map((cell, column) => {
              const tcPr = first(cell, 'tcPr'), merged = first(tcPr, 'vMerge'), cellMarks = [...rowMarks, ...(tcPr ? propertiesRevisions(tcPr) : [])];
              const span = Number(attr(first(tcPr, 'gridSpan'), 'val'));
              return { gridSpan: Number.isInteger(span) && span >= 1 && span <= 16384 ? span : 1,
                verticalMerge: merged ? attr(merged, 'val') === 'restart' ? 'restart' as const : 'continue' as const : undefined,
                revisions: cellMarks, blocks: blocks(cell, position + '/tr:' + rowIndex + '/tc:' + column, cellMarks) };
            }) };
          });
          result.push({ kind: 'table', id: part + '#' + position, part, path: position, rows, revisions });
        } else if (W.includes(node.namespaceURI ?? '') && revisionNames.has(node.localName)) result.push(...blocks(node, position, [...inherited, revision(node)]));
        else if (is(node, W, 'sdt') || is(node, W, 'sdtContent') || is(node, W, 'customXml')) result.push(...blocks(node, position, inherited));
        else if (!is(node, W, 'sectPr') && !is(node, W, 'tcPr') && !is(node, W, 'sdtPr')) warn('unsupported-block', '此块未作正文提取；原字节仍是唯一完整原件。', part, position);
      });
      return result;
    }
    const content = blocks(root, kind + (referenceId === undefined ? '' : ':' + referenceId));
    if (Array.from(root.getElementsByTagName('*')).some(node => node.localName === 'anchor' && (node.namespaceURI ?? '').endsWith('wordprocessingDrawing'))) warn('floating-layout-unverified', '浮动对象只保留关系、文字或可用图片，未恢复锚定、环绕及坐标。', part);
    for (const node of descendants(root, W, 'rFonts')) for (const key of ['ascii', 'hAnsi', 'eastAsia', 'cs']) { const font = attr(node, key); if (font) fonts.add(font); }
    for (const section of descendants(root, W, 'sectPr')) {
      const cols = first(section, 'cols'), page = first(section, 'pgSz'), num = Number(attr(cols, 'num'));
      const positive = (value: string) => /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : undefined;
      sections.push({ part, path: kind + '/sectPr:' + sections.length, columns: Number.isInteger(num) && num > 0 ? num : Math.max(1, cols ? children(cols, 'col').length : 0), pageWidthTwips: positive(attr(page, 'w')), pageHeightTwips: positive(attr(page, 'h')), landscape: attr(page, 'orient') === 'landscape' });
    }
    return { kind, part, referenceId, author: attr(root, 'author') || undefined, date: attr(root, 'date') || undefined, text: paragraphs.map(paragraph => paragraph.text).join('\n'), blocks: content, paragraphs };
  }
  const stories: DocxStory[] = [story(body, mainPart, 'main')], loaded = new Set<string>([mainPart]);
  for (const kind of ['header', 'footer', 'footnotes', 'endnotes', 'comments'] as const) {
    for (const rel of related(mainPart, kind)) {
      if (loaded.has(rel.part!)) continue; loaded.add(rel.part!);
      const document = await xml(rel.part!);
      if (!is(document.documentElement, W, kind === 'header' ? 'hdr' : kind === 'footer' ? 'ftr' : kind)) fail('docx-invalid-story', rel.part!);
      if (kind === 'header' || kind === 'footer') stories.push(story(document.documentElement, rel.part!, kind));
      else for (const note of children(document.documentElement, kind === 'comments' ? 'comment' : kind.slice(0, -1))) {
        if (attr(note, 'type') === 'separator' || attr(note, 'type') === 'continuationSeparator') continue;
        stories.push(story(note, rel.part!, kind === 'comments' ? 'comment' : kind === 'footnotes' ? 'footnote' : 'endnote', attr(note, 'id')));
      }
    }
  }
  for (const rel of related(mainPart, 'fontTable')) {
    const document = await xml(rel.part!); if (!is(document.documentElement, W, 'fonts')) fail('docx-invalid-font-table', rel.part!);
  }
  for (const document of cache.values()) {
    for (const node of descendants(document.documentElement, W, 'rFonts')) for (const key of ['ascii', 'hAnsi', 'eastAsia', 'cs']) { const font = attr(node, key); if (font) fonts.add(font); }
    for (const node of descendants(document.documentElement, W, 'font')) { const font = attr(node, 'name'); if (font) fonts.add(font); }
  }
  const images: DocxImage[] = []; let imageBytes = 0;
  if (imageParts.size > DOCX_INTAKE_LIMITS.images) fail('docx-image-budget');
  for (const part of imageParts) {
    const data = await readEntry(zip, part, entries.get(part)!, DOCX_INTAKE_LIMITS.imageBytes, signal); signal?.throwIfAborted();
    if ((imageBytes += data.length) > DOCX_INTAKE_LIMITS.imageTotalBytes) fail('docx-image-budget');
    const mediaType = imageMediaType(data);
    if (!mediaType) { warn('image-format-blocked', '只开放签名匹配的PNG/JPEG/GIF/WebP；SVG、WMF、EMF及未知格式不作为可渲染资源。', part); continue; }
    if (contentType(part) !== mediaType) warn('image-content-type-mismatch', '图片媒体类型按字节签名限定，未信任包内声明。', part);
    const digest = await crypto.subtle.digest('SHA-256', data); signal?.throwIfAborted();
    images.push({ id: 'docx:' + byteVersion + ':' + part, part, mediaType, byteVersion: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''), bytes: new Blob([data], { type: mediaType }) });
  }
  if (Array.from(cache.values()).some(document => Array.from(document.getElementsByTagName('*')).some(node => W.includes(node.namespaceURI ?? '') && revisionNames.has(node.localName)))) warn('revisions-preserved', 'text包含删除、插入、移动等观察到的修订文字；修订未自动接受。');
  if (sections.length || stories.some(value => value.kind === 'header' || value.kind === 'footer')) warn('layout-not-rendered', '分节、分栏、页眉脚仅提取，不代表原页或分页结果。');
  if (fonts.size) warn('font-substitution-unverified', '字体只登记，未加载嵌入字体或验证本机替代结果。');
  let quickPreview: DocxQuickPreviewAudit | undefined;
  if (options.auditQuickPreview) {
    const blocked = new Set<string>(), auditedImages: DocxImage[] = [];
    const relationKind = (rel: DocxRelationship) => rel.type.slice(rel.type.lastIndexOf('/') + 1);
    // These are the XML part kinds the existing renderer loads. Reuse the same
    // bounded loader, including its shared XML complexity/byte budgets.
    const xmlKinds = new Set(['officeDocument', 'styles', 'numbering', 'theme', 'fontTable', 'footnotes', 'endnotes', 'header', 'footer', 'settings', 'comments', 'commentsExtended', 'core-properties', 'extended-properties', 'custom-properties']);
    const auditParts = new Set(relationships.filter(rel => rel.status === 'internal' && xmlKinds.has(relationKind(rel))).map(rel => rel.part!));
    // docx-preview falls back to the property parts; the reused math restorer
    // also reads the conventional main/footnote parts without consulting rels.
    for (const part of ['docProps/core.xml', 'docProps/app.xml', 'docProps/custom.xml', 'word/document.xml', 'word/footnotes.xml']) if (entries.has(part)) auditParts.add(part);
    for (const rel of relationships) {
      const kind = relationKind(rel);
      if (['aFChunk', 'altChunk', 'oleObject', 'package', 'control', 'vbaProject', 'video', 'audio', 'chart', 'diagramData', 'diagramLayout', 'diagramColors', 'diagramQuickStyle'].includes(kind)) blocked.add(`快速版式暂不支持此主动或复杂嵌入对象：${kind}（${rel.owner || '包根目录'}）。`);
      if (!officeRelation(rel, 'hyperlink') && rel.status !== 'internal') blocked.add(`快速版式无法安全读取${rel.status === 'blocked-external' ? '外部' : '缺失或不安全的'}关系：${kind}（${rel.owner || '包根目录'}）。`);
    }
    for (const diagnostic of diagnostics) if (diagnostic.code === 'active-content-blocked') blocked.add(`快速版式暂不开放宏／OLE／ActiveX嵌入内容（${diagnostic.part ?? '包内对象'}）。`);
    for (const part of auditParts) {
      signal?.throwIfAborted();
      try {
        const document = await xml(part);
        for (const node of Array.from(document.getElementsByTagName('*'))) {
          if (node.namespaceURI === 'urn:schemas-microsoft-com:vml' || node.localName === 'pict') blocked.add(`快速版式暂不支持未核验的VML／pict对象（${part}）。`);
          if (node.localName === 'AlternateContent') blocked.add(`快速版式暂不支持未核验的AlternateContent替代对象（${part}）。`);
          if (['object', 'OLEObject', 'control', 'altChunk'].includes(node.localName)) blocked.add(`快速版式暂不支持主动嵌入对象／altChunk（${part}）。`);
          if (node.localName === 'graphicData' && Array.from(node.children).some(child => child.localName !== 'pic')) blocked.add(`快速版式暂不支持非图片DrawingML对象（${part}）。`);
          if (node.localName === 'blip') {
            const id = attr(node, 'embed', R) || attr(node, 'link', R), rel = relationships.find(rel => rel.owner === part && rel.id === id);
            if (!rel || !officeRelation(rel, 'image') || rel.status !== 'internal') blocked.add(`快速版式图片引用缺失或未通过安全关系检查（${part}）。`);
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
        blocked.add(`快速版式辅助XML未通过原预算／完整性检查（${part}；${error instanceof DocxIntakeError ? error.code : '检查失败'}）。`);
      }
    }
    const mediaParts = new Set(relationships.filter(rel => officeRelation(rel, 'image') && rel.status === 'internal').map(rel => rel.part!));
    let total = 0;
    if (mediaParts.size > DOCX_INTAKE_LIMITS.images) blocked.add('快速版式图片数量超过原检查预算。');
    else for (const part of mediaParts) {
      signal?.throwIfAborted();
      const entry = entries.get(part)!;
      if ((total += entry.size) > DOCX_INTAKE_LIMITS.imageTotalBytes) { blocked.add('快速版式全部图片容量超过原检查预算。'); break; }
      try {
        let image = images.find(image => image.part === part);
        if (!image) {
          const data = await readEntry(zip, part, entry, DOCX_INTAKE_LIMITS.imageBytes, signal); signal?.throwIfAborted();
          const mediaType = imageMediaType(data);
          if (!mediaType) { blocked.add(`快速版式图片不是受支持的栅格格式（${part}）。`); continue; }
          const digest = await crypto.subtle.digest('SHA-256', data); signal?.throwIfAborted();
          image = { id: 'docx:' + byteVersion + ':' + part, part, mediaType, byteVersion: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''), bytes: new Blob([data], { type: mediaType }) };
        }
        if (contentType(part) !== image.mediaType) blocked.add(`快速版式图片MIME声明与实际字节不一致（${part}）。`);
        auditedImages.push(image);
      } catch (error) {
        signal?.throwIfAborted();
        blocked.add(`快速版式附加图片未通过原预算／完整性检查（${part}；${error instanceof DocxIntakeError ? error.code : '检查失败'}）。`);
      }
    }
    quickPreview = { audited: true, blockedReasons: [...blocked], images: auditedImages };
  }
  signal?.throwIfAborted();
  const primary = stories[0];
  return freeze({ engine: 'malo-docx-intake-1', readOnly: true, source: { byteVersion, byteLength: bytes.size }, mainPart,
    text: primary.text, textPolicy: 'all-revision-runs', textUnit: 'utf16', blocks: primary.blocks, paragraphs: primary.paragraphs,
    headings: primary.paragraphs.filter(value => value.headingLevel !== undefined), stories, formulas, images, relationships,
    fonts: [...fonts], sections, diagnostics, support, ...(quickPreview ? { quickPreview } : {}) });
}
