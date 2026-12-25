import JSZip from 'jszip';
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';

const OPF = 'http://www.idpf.org/2007/opf';
const DC = 'http://purl.org/dc/elements/1.1/';
const XHTML = 'http://www.w3.org/1999/xhtml';
const EPUB = 'http://www.idpf.org/2007/ops';
const NCX = 'http://www.daisy.org/z3986/2005/ncx/';
const MATHML = 'http://www.w3.org/1998/Math/MathML';
const encoder = new TextEncoder();

export class EpubPackageError extends Error {
  constructor(public readonly code: 'invalid-zip' | 'invalid-package' | 'unsafe-path' | 'limit' | 'drm' | 'fixed-layout' | 'unsupported' | 'disposed' | 'unsafe-content', message: string) {
    super(message);
    this.name = 'EpubPackageError';
  }
}

/** A namespace-aware tree produced by a real XML parser. The default uses DOMParser. */
export interface EpubXmlElement {
  name: string;
  namespace: string;
  attributes: { name: string; namespace: string; value: string }[];
  children: EpubXmlElement[];
  text: string;
}
export interface EpubPackageOptions {
  signal?: AbortSignal;
  maxArchiveBytes?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxXmlBytes?: number;
  /** Node callers can supply a standards-based XML parser; never parse with regex. */
  parseXml?: (xml: string) => EpubXmlElement;
}
export interface EpubResource {
  id: string;
  path: string;
  mediaType: string;
  properties: string[];
  size: number;
}
export interface EpubChapter extends EpubResource { linear: boolean }
export interface EpubNavigationItem { title: string; path: string; fragment: string; children: EpubNavigationItem[] }
export interface OpenEpubPackage {
  metadata: { title: string; authors: string[]; language: string; identifier: string; version: '2' | '3'; coverPath?: string };
  spine: EpubChapter[];
  resources: EpubResource[];
  navigation: EpubNavigationItem[];
  /** Returns raw, untrusted XHTML bytes. Pass through the shared HTML sanitizer before rendering. */
  readChapter(id: string, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  readResource(path: string, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  resolveReference(fromPath: string, reference: string): { path: string; fragment: string };
  dispose(): void;
}

function fail(code: EpubPackageError['code'], message: string): never { throw new EpubPackageError(code, message); }
function checkAbort(signal?: AbortSignal) { if (signal?.aborted) throw new DOMException('EPUB operation cancelled', 'AbortError'); }
function hasControls(value: string) { return Array.from(value).some(character => { const code = character.codePointAt(0)!; return code < 32 || code === 127; }); }
function limits(options: EpubPackageOptions) {
  const values = {
    maxArchiveBytes: options.maxArchiveBytes ?? 64 * 1024 * 1024,
    maxEntries: options.maxEntries ?? 4096,
    maxEntryBytes: options.maxEntryBytes ?? 32 * 1024 * 1024,
    maxTotalBytes: options.maxTotalBytes ?? 128 * 1024 * 1024,
    maxXmlBytes: options.maxXmlBytes ?? 2 * 1024 * 1024,
  };
  for (const value of Object.values(values)) if (!Number.isSafeInteger(value) || value < 1) fail('limit', 'EPUB limits must be positive safe integers');
  return values;
}

/** ZIP paths are names, not URLs. Refuse ambiguous names before JSZip can normalize them. */
function archivePath(value: string, directory = false): string {
  const path = directory && value.endsWith('/') ? value.slice(0, -1) : value;
  if (!path || path.length > 1024 || path !== path.normalize('NFC') || hasControls(path) || /[\\:%?#]/u.test(path) || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..'))
    fail('unsafe-path', `Unsafe EPUB path: ${value.slice(0, 120)}`);
  return path;
}

function resolvePath(fromPath: string, reference: string): { path: string; fragment: string } {
  archivePath(fromPath);
  if (!reference || reference.length > 2048 || hasControls(reference) || reference.includes('\\') || reference.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(reference))
    fail('unsafe-path', 'Only container-relative EPUB references are supported');
  const hash = reference.indexOf('#');
  const encodedPath = hash < 0 ? reference : reference.slice(0, hash);
  if (encodedPath.includes('?') || /%2f|%5c|%00/i.test(encodedPath)) fail('unsafe-path', 'Ambiguous EPUB reference');
  let decoded: string;
  let fragment: string;
  try {
    decoded = decodeURIComponent(encodedPath);
    fragment = hash < 0 ? '' : decodeURIComponent(reference.slice(hash + 1));
  } catch { return fail('unsafe-path', 'Invalid URL encoding in EPUB reference'); }
  if (!decoded) return { path: fromPath, fragment };
  if (decoded.startsWith('/') || hasControls(decoded) || /[:\\%?#]/u.test(decoded)) fail('unsafe-path', 'Unsafe EPUB reference');
  const parts = fromPath.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (part === '.') continue;
    if (part === '..') { if (!parts.length) fail('unsafe-path', 'EPUB reference leaves the container'); parts.pop(); }
    else { if (!part) fail('unsafe-path', 'Empty EPUB path segment'); parts.push(part); }
  }
  return { path: archivePath(parts.join('/')), fragment };
}

interface ZipEntry { path: string; name: string; compressed: number; size: number; crc: number; method: number; flags: number; local: number; directory: boolean }

/** Inspect central AND local records without inflating anything (including CRC validation). */
function inspectZip(bytes: Uint8Array, budget: ReturnType<typeof limits>): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const requireBytes = (offset: number, count: number) => { if (offset < 0 || offset + count > bytes.length) fail('invalid-zip', 'Truncated ZIP record'); };
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === bytes.length) { end = at; break; }
  }
  if (end < 0) fail('invalid-zip', 'ZIP end directory is missing');
  const count = u16(end + 10), centralSize = u32(end + 12), central = u32(end + 16);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || count === 0xffff || central === 0xffffffff || centralSize === 0xffffffff)
    fail('unsupported', 'Multi-volume and ZIP64 EPUB containers are not supported');
  if (!count || count > budget.maxEntries) fail('limit', 'EPUB ZIP entry count exceeds the budget');
  if (central + centralSize !== end) fail('invalid-zip', 'Invalid ZIP directory bounds');
  const decodeName = (start: number, length: number, flags: number) => {
    const data = bytes.subarray(start, start + length);
    if (!(flags & 0x800) && data.some(byte => byte > 127)) fail('unsupported', 'Non-UTF8 ZIP names are not supported');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { return fail('invalid-zip', 'Invalid UTF8 ZIP name'); }
  };
  const extraFields = (offset: number, length: number, name: string, nameBytes: Uint8Array) => {
    const stop = offset + length;
    while (offset < stop) {
      if (offset + 4 > stop) fail('invalid-zip', 'Invalid ZIP extra field');
      const tag = u16(offset), size = u16(offset + 2);
      if (offset + 4 + size > stop) fail('invalid-zip', 'Truncated ZIP extra field');
      if (tag === 1) fail('unsupported', 'ZIP64 is not supported');
      // JSZip also reads the Info-ZIP Unicode path extra. It may not override
      // the path already checked from the local/central UTF8 name.
      if (tag === 0x7075) {
        if (size < 5 || bytes[offset + 4] !== 1 || u32(offset + 5) !== crc32(nameBytes) || decodeName(offset + 9, size - 5, 0x800) !== name)
          fail('unsafe-path', 'Alternate ZIP Unicode path does not match its UTF8 name');
      }
      offset += 4 + size;
      if (offset > stop) fail('invalid-zip', 'Truncated ZIP extra field');
    }
  };
  const entries = new Map<string, ZipEntry>();
  let at = central, total = 0;
  for (let index = 0; index < count; index++) {
    requireBytes(at, 46);
    if (u32(at) !== 0x02014b50) fail('invalid-zip', 'Invalid ZIP central record');
    const flags = u16(at + 8), method = u16(at + 10), compressed = u32(at + 20), size = u32(at + 24);
    const nameSize = u16(at + 28), extraSize = u16(at + 30), commentSize = u16(at + 32), local = u32(at + 42);
    requireBytes(at + 46, nameSize + extraSize + commentSize);
    if ((flags & 1) || (flags & 0x40)) fail('drm', 'Encrypted ZIP entries cannot be read');
    if ((flags & ~0x808) || ![0, 8].includes(method)) fail('unsupported', 'Unsupported ZIP flags or compression');
    if (u16(at + 34) || local === 0xffffffff || size === 0xffffffff || compressed === 0xffffffff || ((u32(at + 38) >>> 16) & 0xf000) === 0xa000)
      fail('unsupported', 'Unsupported ZIP disk, ZIP64 entry or symbolic link');
    const name = decodeName(at + 46, nameSize, flags), directory = name.endsWith('/'), path = archivePath(name, directory);
    if (entries.has(path)) fail('invalid-zip', `Duplicate EPUB path: ${path}`);
    if (size > budget.maxEntryBytes || (total += size) > budget.maxTotalBytes) fail('limit', 'EPUB uncompressed size exceeds the budget');
    if ((directory && (size || compressed)) || (method === 0 && compressed !== size)) fail('invalid-zip', 'Inconsistent ZIP entry size');
    extraFields(at + 46 + nameSize, extraSize, name, bytes.subarray(at + 46, at + 46 + nameSize));
    entries.set(path, { path, name, compressed, size, crc: u32(at + 16), method, flags, local, directory });
    at += 46 + nameSize + extraSize + commentSize;
  }
  if (at !== central + centralSize) fail('invalid-zip', 'ZIP directory size does not match its entries');
  let expected = 0;
  for (const entry of [...entries.values()].sort((a, b) => a.local - b.local)) {
    const offset = entry.local;
    requireBytes(offset, 30);
    if (offset !== expected || u32(offset) !== 0x04034b50 || u16(offset + 6) !== entry.flags || u16(offset + 8) !== entry.method)
      fail('invalid-zip', 'Overlapping or inconsistent ZIP local records');
    const nameSize = u16(offset + 26), extraSize = u16(offset + 28);
    requireBytes(offset + 30, nameSize + extraSize + entry.compressed);
    if (decodeName(offset + 30, nameSize, entry.flags) !== entry.name) fail('invalid-zip', 'ZIP local and central names differ');
    extraFields(offset + 30 + nameSize, extraSize, entry.name, bytes.subarray(offset + 30, offset + 30 + nameSize));
    if (!(entry.flags & 8) && (u32(offset + 14) !== entry.crc || u32(offset + 18) !== entry.compressed || u32(offset + 22) !== entry.size))
      fail('invalid-zip', 'ZIP local and central sizes differ');
    expected = offset + 30 + nameSize + extraSize + entry.compressed;
    if (entry.flags & 8) {
      requireBytes(expected, 12);
      if (u32(expected) === 0x08074b50) { expected += 4; requireBytes(expected, 12); }
      if (u32(expected) !== entry.crc || u32(expected + 4) !== entry.compressed || u32(expected + 8) !== entry.size) fail('invalid-zip', 'Invalid ZIP data descriptor');
      expected += 12;
    }
    if (expected > central) fail('invalid-zip', 'ZIP data overlaps its directory');
    if (entry.path === 'mimetype' && (offset !== 0 || entry.method !== 0 || extraSize)) fail('invalid-package', 'EPUB mimetype must be the first stored entry without extra fields');
  }
  if (expected !== central) fail('invalid-zip', 'Unexpected data outside ZIP entries');
  if (!entries.has('mimetype')) fail('invalid-package', 'EPUB mimetype is missing');
  if (entries.has('META-INF/encryption.xml')) fail('drm', 'EPUB encryption.xml is not supported, including font obfuscation');
  for (const entry of entries.values()) {
    const parts = entry.path.split('/');
    while (parts.length > 1) { parts.pop(); const ancestor = entries.get(parts.join('/')); if (ancestor && !ancestor.directory) fail('invalid-zip', 'ZIP file/directory path collision'); }
  }
  return entries;
}

const crcTable = Array.from({ length: 256 }, (_, byte) => { let value = byte; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
function crc32(bytes: Uint8Array) { let value = 0xffffffff; for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8); return (value ^ 0xffffffff) >>> 0; }

function nativeXml(xml: string): EpubXmlElement {
  if (typeof DOMParser === 'undefined') fail('unsupported', 'This environment needs a standards-based parseXml adapter');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagNameNS('*', 'parsererror').length) fail('invalid-package', 'Malformed EPUB XML');
  let count = 0;
  const convert = (element: Element, depth: number): EpubXmlElement => {
    if (depth > 128 || ++count > 50000) fail('limit', 'EPUB XML tree exceeds the structural budget');
    return { name: element.localName, namespace: element.namespaceURI ?? '', attributes: Array.from(element.attributes, attribute => ({ name: attribute.localName, namespace: attribute.namespaceURI ?? '', value: attribute.value })), children: Array.from(element.children, child => convert(child, depth + 1)), text: element.textContent ?? '' };
  };
  return convert(document.documentElement, 0);
}
function parseXml(bytes: Uint8Array | string, options: EpubPackageOptions): EpubXmlElement {
  const budget = limits(options);
  if ((typeof bytes === 'string' ? encoder.encode(bytes).length : bytes.length) > budget.maxXmlBytes) fail('limit', 'EPUB XML exceeds the metadata budget');
  let xml: string;
  try { xml = typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return fail('invalid-package', 'EPUB XML must be valid UTF8'); }
  if (Array.from(xml).some(character => { const code = character.codePointAt(0)!; return (code < 32 && ![9, 10, 13].includes(code)) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff; })) fail('invalid-package', 'Invalid XML character in EPUB');
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml)) fail('invalid-package', 'DTD and entity declarations are not accepted');
  if (/^\s*<\?xml[^?]*encoding\s*=\s*["'](?!utf-8["'])/i.test(xml)) fail('unsupported', 'Only UTF8 EPUB XML is supported');
  try { return (options.parseXml ?? nativeXml)(xml); }
  catch (error) { if (error instanceof EpubPackageError) throw error; return fail('invalid-package', 'Malformed EPUB XML'); }
}
function attr(node: EpubXmlElement, name: string, namespace = '') { return node.attributes.find(attribute => attribute.name === name && attribute.namespace === namespace)?.value ?? ''; }
function children(node: EpubXmlElement, name: string, namespace: string) { return node.children.filter(child => child.name === name && child.namespace === namespace); }
function one(node: EpubXmlElement, name: string, namespace: string) { const matches = children(node, name, namespace); if (matches.length !== 1) fail('invalid-package', `EPUB requires one ${name}`); return matches[0]; }
function descendants(node: EpubXmlElement, name: string, namespace: string): EpubXmlElement[] { return [...(node.name === name && node.namespace === namespace ? [node] : []), ...node.children.flatMap(child => descendants(child, name, namespace))]; }
function tokens(value: string) { return value.trim().split(/\s+/).filter(Boolean); }

export async function openEpubPackage(blob: Blob, options: EpubPackageOptions = {}): Promise<OpenEpubPackage> {
  const budget = limits(options);
  checkAbort(options.signal);
  if (!blob.size || blob.size > budget.maxArchiveBytes) fail('limit', 'EPUB archive exceeds the input budget');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  checkAbort(options.signal);
  const entries = inspectZip(bytes, budget);
  let zip: JSZip | undefined;
  try { zip = await JSZip.loadAsync(bytes, { createFolders: false, checkCRC32: false }); }
  catch { return fail('invalid-zip', 'EPUB ZIP could not be opened'); }
  const lifetime = new AbortController();
  let disposed = false;
  let queue: Promise<unknown> = Promise.resolve();
  const assertActive = (signal?: AbortSignal) => { if (disposed) fail('disposed', 'EPUB package is disposed'); checkAbort(options.signal); checkAbort(signal); };
  const dispose = () => { disposed = true; lifetime.abort(); zip = undefined; entries.clear(); options.signal?.removeEventListener('abort', dispose); };
  options.signal?.addEventListener('abort', dispose, { once: true });
  const read = (path: string, signal?: AbortSignal): Promise<Uint8Array> => {
    const work = async () => {
      assertActive(signal);
      const entry = entries.get(path), file = zip?.file(path);
      if (!entry || entry.directory || !file) fail('invalid-package', `EPUB resource is missing: ${path}`);
      return new Promise<Uint8Array>((resolve, reject) => {
        // The documented streaming API is omitted from JSZip 3.10's bundled declaration.
        const stream = (file as JSZip.JSZipObject & { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
        const chunks: Uint8Array[] = [];
        let size = 0, done = false;
        const signals = [options.signal, signal, lifetime.signal].filter((value): value is AbortSignal => !!value);
        const cleanup = () => { for (const item of signals) item.removeEventListener('abort', abort); chunks.length = 0; };
        const stop = (error: unknown) => { if (done) return; done = true; stream.pause(); cleanup(); reject(error); };
        const abort = () => stop(new DOMException('EPUB operation cancelled', 'AbortError'));
        for (const item of signals) item.addEventListener('abort', abort, { once: true });
        stream.on('data', chunk => {
          if (done) return;
          size += chunk.length;
          if (size > entry.size || size > budget.maxEntryBytes) { stop(new EpubPackageError('limit', 'EPUB inflation exceeded the declared entry budget')); return; }
          chunks.push(chunk);
        }).on('error', () => stop(new EpubPackageError('invalid-zip', 'EPUB entry decompression failed'))).on('end', () => {
          if (done) return;
          const result = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
          if (size !== entry.size || crc32(result) !== entry.crc) { stop(new EpubPackageError('invalid-zip', 'EPUB entry size or CRC does not match')); return; }
          done = true; cleanup(); resolve(result);
        });
        if (signals.some(item => item.aborted)) abort(); else stream.resume();
      });
    };
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  };
  const xml = async (path: string) => {
    if ((entries.get(path)?.size ?? 0) > budget.maxXmlBytes) fail('limit', 'EPUB XML exceeds the metadata budget');
    return parseXml(await read(path), options);
  };
  try {
    if (new TextDecoder().decode(await read('mimetype')) !== 'application/epub+zip') fail('invalid-package', 'Incorrect EPUB mimetype');
    const container = await xml('META-INF/container.xml');
    const containerNS = 'urn:oasis:names:tc:opendocument:xmlns:container';
    if (container.name !== 'container' || container.namespace !== containerNS) fail('invalid-package', 'Invalid EPUB container root');
    const rootfiles = children(one(container, 'rootfiles', containerNS), 'rootfile', containerNS);
    const rootfile = rootfiles.find(node => attr(node, 'media-type') === 'application/oebps-package+xml');
    if (!rootfile) fail('invalid-package', 'EPUB package rootfile is missing');
    const packagePath = archivePath(attr(rootfile, 'full-path'));
    const packageNode = await xml(packagePath);
    if (packageNode.name !== 'package' || packageNode.namespace !== OPF) fail('invalid-package', 'Invalid EPUB package root');
    const rawVersion = attr(packageNode, 'version');
    const version: '2' | '3' = rawVersion === '2.0' ? '2' : /^3\.\d+$/.test(rawVersion) ? '3' : fail('unsupported', 'Only EPUB2 and EPUB3 packages are supported');
    const metadataNode = one(packageNode, 'metadata', OPF);
    if (children(metadataNode, 'meta', OPF).some(node => (attr(node, 'property') === 'rendition:layout' && node.text.trim() === 'pre-paginated') || (attr(node, 'name') === 'fixed-layout' && attr(node, 'content') === 'true')))
      fail('fixed-layout', 'Fixed-layout EPUB is not supported by this reflowable reader');
    const resources: EpubResource[] = [];
    const byId = new Map<string, EpubResource>(), byPath = new Map<string, EpubResource>();
    for (const item of children(one(packageNode, 'manifest', OPF), 'item', OPF)) {
      const id = attr(item, 'id'), reference = resolvePath(packagePath, attr(item, 'href')), mediaType = attr(item, 'media-type');
      if (!id || byId.has(id) || byPath.has(reference.path) || reference.fragment || !mediaType) fail('invalid-package', 'Invalid or duplicate EPUB manifest item');
      const entry = entries.get(reference.path);
      if (!entry || entry.directory || reference.path === 'mimetype' || reference.path.startsWith('META-INF/')) fail('invalid-package', `EPUB manifest resource is missing or reserved: ${reference.path}`);
      const resource = { id, path: reference.path, mediaType, properties: tokens(attr(item, 'properties')), size: entry.size };
      resources.push(resource); byId.set(id, resource); byPath.set(resource.path, resource);
    }
    const spineNode = one(packageNode, 'spine', OPF);
    const spine = children(spineNode, 'itemref', OPF).map(item => {
      if (tokens(attr(item, 'properties')).includes('rendition:layout-pre-paginated')) fail('fixed-layout', 'Fixed-layout EPUB chapters are not supported');
      const resource = byId.get(attr(item, 'idref'));
      if (!resource) fail('invalid-package', 'EPUB spine references an unknown manifest item');
      if (resource.mediaType !== 'application/xhtml+xml') fail('unsupported', 'Only XHTML EPUB spine documents are supported');
      return { ...resource, linear: attr(item, 'linear') !== 'no' };
    });
    if (!spine.length || !spine.some(chapter => chapter.linear)) fail('invalid-package', 'EPUB has no linear reading order');
    const firstDC = (name: string) => children(metadataNode, name, DC)[0]?.text.trim() ?? '';
    const identifierId = attr(packageNode, 'unique-identifier');
    const identifier = children(metadataNode, 'identifier', DC).find(node => attr(node, 'id') === identifierId)?.text.trim() ?? '';
    if (!firstDC('title') || !firstDC('language') || !identifier) fail('invalid-package', 'EPUB title, language or unique identifier is missing');
    const coverId = children(metadataNode, 'meta', OPF).find(node => attr(node, 'name') === 'cover')?.attributes.find(attribute => attribute.name === 'content' && !attribute.namespace)?.value;
    const coverPath = resources.find(resource => resource.properties.includes('cover-image'))?.path ?? (coverId ? byId.get(coverId)?.path : undefined);
    const metadata = { title: firstDC('title'), authors: children(metadataNode, 'creator', DC).map(node => node.text.trim()).filter(Boolean), language: firstDC('language'), identifier, version, ...(coverPath ? { coverPath } : {}) };
    const navResources = resources.filter(resource => resource.properties.includes('nav'));
    if (version === '3' && navResources.length !== 1) fail('invalid-package', 'EPUB3 requires one navigation document');
    const navResource = version === '3' ? navResources[0] : byId.get(attr(spineNode, 'toc'));
    if (!navResource) fail('invalid-package', 'EPUB navigation is missing');
    const nav = await xml(navResource.path);
    const target = (href: string) => { const result = resolvePath(navResource.path, href); if (!byPath.has(result.path)) fail('invalid-package', 'EPUB navigation target is not in the manifest'); return result; };
    let navigation: EpubNavigationItem[];
    if (version === '3') {
      if (navResource.mediaType !== 'application/xhtml+xml' || nav.name !== 'html' || nav.namespace !== XHTML) fail('invalid-package', 'Invalid EPUB3 navigation XHTML');
      const toc = descendants(nav, 'nav', XHTML).filter(node => tokens(attr(node, 'type', EPUB)).includes('toc'));
      if (toc.length !== 1) fail('invalid-package', 'EPUB3 navigation requires one toc');
      const list = (ol: EpubXmlElement): EpubNavigationItem[] => children(ol, 'li', XHTML).map(li => {
        const label = li.children.find(node => node.namespace === XHTML && (node.name === 'a' || node.name === 'span'));
        if (!label) fail('invalid-package', 'EPUB navigation item has no label');
        const nested = children(li, 'ol', XHTML).flatMap(list);
        const destination = label.name === 'a' ? target(attr(label, 'href')) : nested[0];
        if (!destination) fail('invalid-package', 'EPUB navigation group has no destination');
        const title = label.text.trim() || descendants(label, 'img', XHTML)
          .map(image => attr(image, 'alt').trim()).filter(Boolean).join(' ');
        return { title, path: destination.path, fragment: destination.fragment, children: nested };
      });
      navigation = list(one(toc[0], 'ol', XHTML));
    } else {
      if (navResource.mediaType !== 'application/x-dtbncx+xml' || nav.name !== 'ncx' || nav.namespace !== NCX) fail('invalid-package', 'Invalid EPUB2 NCX');
      const points = (node: EpubXmlElement): EpubNavigationItem[] => children(node, 'navPoint', NCX).map(point => ({ title: one(one(point, 'navLabel', NCX), 'text', NCX).text.trim(), ...target(attr(one(point, 'content', NCX), 'src')), children: points(point) }));
      navigation = points(one(nav, 'navMap', NCX));
    }
    assertActive();
    const chapterPaths = new Map(spine.map(chapter => [chapter.id, chapter.path]));
    return {
      metadata, spine, resources, navigation,
      readChapter: (id, readOptions = {}) => {
        assertActive(readOptions.signal);
        const path = chapterPaths.get(id);
        if (!path) return Promise.reject(new EpubPackageError('invalid-package', 'Unknown EPUB chapter'));
        return read(path, readOptions.signal);
      },
      readResource: (path, readOptions = {}) => {
        assertActive(readOptions.signal); archivePath(path);
        if (!byPath.has(path)) return Promise.reject(new EpubPackageError('invalid-package', 'Resource is not in the EPUB manifest'));
        return read(path, readOptions.signal);
      },
      resolveReference: (from, reference) => { assertActive(); if (!byPath.has(from)) fail('unsafe-path', 'Unknown source resource'); const result = resolvePath(from, reference); if (!byPath.has(result.path)) fail('invalid-package', 'Reference is not in the EPUB manifest'); return result; },
      dispose,
    };
  } catch (error) { dispose(); throw error; }
}

export interface CreateEpub3Input {
  title: string;
  author?: string;
  language: string;
  identifier?: string;
  modified?: Date;
  /** Trusted generated XHTML only; complete documents or body fragments, never raw imported HTML. */
  chapters: { id: string; title: string; xhtml: string }[];
  /** Paths are relative to EPUB/. Raster image resources only in this first generator. */
  resources?: { id: string; href: string; mediaType: 'image/png' | 'image/jpeg' | 'image/gif'; data: Uint8Array; cover?: boolean }[];
}
function escapeXml(value: string) { return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
function xhtmlDocument(title: string, language: string, body: string) { return `<?xml version="1.0" encoding="utf-8"?><html xmlns="${XHTML}" xmlns:epub="${EPUB}" lang="${escapeXml(language)}" xml:lang="${escapeXml(language)}"><head><title>${escapeXml(title)}</title><meta charset="utf-8"/></head><body>${body}</body></html>`; }

/** Package trusted generated XHTML. Validation rejects unsafe input; it does not sanitize HTML. */
export async function createEpub3(input: CreateEpub3Input, options: EpubPackageOptions = {}): Promise<Blob> {
  const budget = limits(options);
  checkAbort(options.signal);
  const title = input.title.trim(), language = input.language.trim();
  if (!title || !language || !/^[a-z]{2,8}(?:-[a-z\d]{1,8})*$|^und$/i.test(language) || !input.chapters.length) fail('invalid-package', 'EPUB title, BCP47 language and chapters are required');
  if (input.chapters.length + (input.resources?.length ?? 0) + 4 > budget.maxEntries) fail('limit', 'EPUB output has too many entries');
  const identifier = input.identifier?.trim() || `urn:uuid:${crypto.randomUUID()}`;
  const modified = input.modified ?? new Date();
  if (!Number.isFinite(modified.getTime())) fail('invalid-package', 'Invalid EPUB modification date');
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE', createFolders: false });
  const ids = new Set<string>(['nav']), paths = new Set<string>(['EPUB/nav.xhtml']);
  const validId = (id: string) => { if (!/^[a-z_][a-z\d_.-]*$/i.test(id) || ids.has(id)) fail('invalid-package', 'EPUB output IDs must be unique XML names'); ids.add(id); };
  const manifest: string[] = [], spine: string[] = [], nav: string[] = [];
  const chapters = input.chapters.map(chapter => {
    validId(chapter.id);
    if (!chapter.title.trim()) fail('invalid-package', 'EPUB chapters require a navigation title');
    const path = `EPUB/chapters/${chapter.id}.xhtml`;
    paths.add(path);
    const xhtml = /^\s*(?:<\?xml[^?]*\?>\s*)?<html(?:\s|>)/.test(chapter.xhtml) ? chapter.xhtml : xhtmlDocument(chapter.title, language, chapter.xhtml);
    return { ...chapter, path, xhtml, node: parseXml(xhtml, options) };
  });
  let coverId: string | undefined;
  let total = 19;
  if (budget.maxEntryBytes < total || budget.maxTotalBytes < total) fail('limit', 'EPUB output size exceeds the budget');
  const addFile = (path: string, data: Uint8Array | string) => {
    const size = typeof data === 'string' ? encoder.encode(data).length : data.length;
    if (size > budget.maxEntryBytes || (total += size) > budget.maxTotalBytes) fail('limit', 'EPUB output size exceeds the budget');
    zip.file(path, data, { createFolders: false, compression: 'DEFLATE' });
  };
  const addXml = (path: string, value: string) => { parseXml(value, options); addFile(path, value); };
  for (const resource of input.resources ?? []) {
    checkAbort(options.signal); validId(resource.id);
    const href = archivePath(resource.href), path = `EPUB/${href}`;
    if ([...paths, 'EPUB/package.opf'].some(existing => existing === path || existing.startsWith(path + '/') || path.startsWith(existing + '/')) || !['image/png', 'image/jpeg', 'image/gif'].includes(resource.mediaType)) fail('invalid-package', 'Duplicate, conflicting or unsupported EPUB resource');
    const bytes = resource.data;
    const signatureMatches = resource.mediaType === 'image/png' ? [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) : resource.mediaType === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : /^GIF8[79]a$/.test(new TextDecoder().decode(bytes.subarray(0, 6)));
    if (!signatureMatches) fail('invalid-package', 'EPUB image signature does not match its media type');
    if (resource.cover) { if (coverId) fail('invalid-package', 'EPUB can have only one cover image'); coverId = resource.id; }
    paths.add(path); addFile(path, bytes);
    manifest.push(`<item id="${resource.id}" href="${escapeXml(href)}" media-type="${resource.mediaType}"${resource.cover ? ' properties="cover-image"' : ''}/>`);
  }
  const imagePaths = new Set((input.resources ?? []).map(resource => `EPUB/${resource.href}`));
  const anchors = new Map<string, Set<string>>([['EPUB/nav.xhtml', new Set(['toc'])]]);
  const links: { path: string; fragment: string }[] = [];
  const passiveHtml = new Set('html head title meta body address article aside section nav main header footer h1 h2 h3 h4 h5 h6 p div span a abbr b bdi bdo br blockquote cite code data dd del details dfn dl dt em figcaption figure hr i img ins kbd li mark ol pre q rp rt ruby s samp small strong sub summary sup table caption colgroup col tbody td tfoot th thead tr time u ul var wbr'.split(' '));
  const presentationMath = new Set('math mrow mi mn mo mtext mspace ms mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mlabeledtr mtr mtd semantics annotation'.split(' '));
  for (const chapter of chapters) {
    checkAbort(options.signal);
    if (chapter.node.name !== 'html' || chapter.node.namespace !== XHTML) fail('invalid-package', 'EPUB chapter must be namespace-correct XHTML');
    const head = one(chapter.node, 'head', XHTML);
    if (!one(head, 'title', XHTML).text.trim()) fail('invalid-package', 'EPUB XHTML requires a title');
    one(chapter.node, 'body', XHTML);
    const anchorIds = new Set<string>();
    const walk = (node: EpubXmlElement, depth = 0) => {
      if (!(node.namespace === XHTML ? passiveHtml : node.namespace === MATHML ? presentationMath : new Set()).has(node.name)) fail('unsafe-content', 'EPUB generation accepts passive XHTML and Presentation MathML only');
      if (node.namespace === XHTML && ((node.name === 'html' && depth !== 0) || (['head', 'body'].includes(node.name) && depth !== 1))) fail('invalid-package', 'EPUB XHTML document structure is invalid');
      if (node.name === 'meta' && node.attributes.some(attribute => attribute.name.toLowerCase() === 'http-equiv')) fail('unsafe-content', 'Active EPUB metadata is not accepted');
      const id = attr(node, 'id');
      if (id) { if (anchorIds.has(id)) fail('invalid-package', 'Duplicate chapter anchor'); anchorIds.add(id); }
      for (const attribute of node.attributes) {
        const name = attribute.name.toLowerCase();
        if (/^on/i.test(name) || ['style', 'srcdoc', 'srcset', 'action', 'formaction', 'poster', 'background', 'ping', 'definitionurl', 'altimg', 'longdesc', 'cite', 'profile', 'manifest'].includes(name) || (name === 'base' && attribute.namespace === 'http://www.w3.org/XML/1998/namespace')) fail('unsafe-content', 'Active EPUB attributes are not accepted');
        if (['href', 'src', 'data'].includes(name)) {
          const reference = resolvePath(chapter.path, attribute.value);
          if (!paths.has(reference.path)) fail('invalid-package', `EPUB output resource is missing: ${reference.path}`);
          if (node.name === 'img' && (!imagePaths.has(reference.path) || reference.fragment)) fail('invalid-package', 'EPUB img must reference a bundled raster image');
          links.push(reference);
        }
      }
      if (node.name === 'img' && (!node.attributes.some(attribute => attribute.name === 'alt' && !attribute.namespace) || !attr(node, 'src'))) fail('invalid-package', 'EPUB images require src and explicit alt text (empty for decoration)');
      for (const child of node.children) walk(child, depth + 1);
    };
    walk(chapter.node);
    anchors.set(chapter.path, anchorIds);
    const hasMath = descendants(chapter.node, 'math', MATHML).length > 0;
    addFile(chapter.path, chapter.xhtml);
    manifest.push(`<item id="${chapter.id}" href="chapters/${chapter.id}.xhtml" media-type="application/xhtml+xml"${hasMath ? ' properties="mathml"' : ''}/>`);
    spine.push(`<itemref idref="${chapter.id}"/>`);
    nav.push(`<li><a href="chapters/${chapter.id}.xhtml">${escapeXml(chapter.title)}</a></li>`);
  }
  for (const link of links) if (link.fragment && !anchors.get(link.path)?.has(link.fragment)) fail('invalid-package', 'EPUB output link has no matching chapter anchor');
  addXml('META-INF/container.xml', `<?xml version="1.0" encoding="utf-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  addXml('EPUB/nav.xhtml', xhtmlDocument(title, language, `<nav epub:type="toc" id="toc"><h1>${escapeXml(title)}</h1><ol>${nav.join('')}</ol></nav>`));
  addXml('EPUB/package.opf', `<?xml version="1.0" encoding="utf-8"?><package xmlns="${OPF}" version="3.0" unique-identifier="publication-id"><metadata xmlns:dc="${DC}"><dc:identifier id="publication-id">${escapeXml(identifier)}</dc:identifier><dc:title>${escapeXml(title)}</dc:title><dc:language>${escapeXml(language)}</dc:language>${input.author?.trim() ? `<dc:creator>${escapeXml(input.author.trim())}</dc:creator>` : ''}<meta property="dcterms:modified">${modified.toISOString().replace(/\.\d{3}Z$/, 'Z')}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>`);
  checkAbort(options.signal);
  const data = await new Promise<Uint8Array>((resolve, reject) => {
    const stream = zip.generateInternalStream({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 }, platform: 'DOS' });
    const chunks: Uint8Array[] = [];
    let size = 0, done = false;
    const cleanup = () => { chunks.length = 0; options.signal?.removeEventListener('abort', abort); };
    const stop = (error: unknown) => { if (done) return; done = true; stream.pause(); cleanup(); reject(error); };
    const abort = () => stop(new DOMException('EPUB generation cancelled', 'AbortError'));
    options.signal?.addEventListener('abort', abort, { once: true });
    stream.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > budget.maxArchiveBytes) { stop(new EpubPackageError('limit', 'EPUB output archive exceeds the budget')); return; }
      chunks.push(chunk);
    }).on('error', () => stop(new EpubPackageError('invalid-package', 'EPUB ZIP generation failed'))).on('end', () => {
      if (done) return;
      const result = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      done = true; cleanup(); resolve(result);
    });
    if (options.signal?.aborted) abort(); else stream.resume();
  });
  checkAbort(options.signal);
  return new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/epub+zip' });
}

/** Core Markdown (raw HTML disabled) or plain text to a single generated chapter. */
export async function createEpub3FromText(input: Omit<CreateEpub3Input, 'chapters'> & { content: string; format: 'markdown' | 'text' }, options: EpubPackageOptions = {}): Promise<Blob> {
  checkAbort(options.signal);
  if (encoder.encode(input.content).length > limits(options).maxXmlBytes) fail('limit', 'EPUB source text exceeds the chapter budget');
  let body: string;
  if (input.format === 'text') body = input.content.split(/\r?\n\s*\r?\n/).map(paragraph => `<p>${escapeXml(paragraph).replace(/\r?\n/g, '<br/>')}</p>`).join('');
  else {
    const md = new MarkdownIt({ html: false, xhtmlOut: true, linkify: false }).use(footnote);
    md.renderer.rules.footnote_ref = (list, index) => { const meta = list[index].meta as { id: number; subId: number }; const suffix = meta.subId > 0 ? `:${meta.subId}` : ''; return `<sup><a href="#fn${meta.id + 1}" id="fnref${meta.id + 1}${suffix}" epub:type="noteref" role="doc-noteref">[${meta.id + 1}]</a></sup>`; };
    md.renderer.rules.footnote_open = (list, index) => `<li id="fn${(list[index].meta as { id: number }).id + 1}" epub:type="footnote" role="doc-footnote">`;
    body = md.render(input.content);
  }
  return createEpub3({ ...input, chapters: [{ id: 'chapter-1', title: input.title, xhtml: xhtmlDocument(input.title, input.language, body) }] }, options);
}
