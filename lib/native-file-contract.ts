import type { FileMetadata, OpenDocument } from './documents';
import type { FolderScan } from './library-workspace';

type PathRequest = { path: string };
export type NativeLocalLinkInfo = {
  path: string; fragment: string; ignoredQuery: boolean;
  kind: 'file' | 'folder' | 'blocked' | 'missing' | 'unavailable';
  code?: string | null; parentExists: boolean; association: 'none' | 'self' | 'other'; textReadable: boolean;
};
type SaveFields = {
  source?: { ownerId: string; hostSessionId: string; frontendEpoch: string; allowRootChange: boolean };
  content: string;
  encoding?: string;
  imagePaths?: string[];
  occupiedPaths?: string[];
  name?: string;
};
type ExportFields = {
  content: string;
  path?: string;
  name?: string;
  occupiedPaths?: string[];
  paper?: string;
  margin?: number;
  landscape?: boolean;
  /** Isolated native geometry probe; product availability remains gated. */
  pdfLayout?: 'source-pages';
  sourcePageWidthPt?: number;
  sourcePageHeightPt?: number;
};
export type NativeFileRequests = {
  'space-read': PathRequest & { sourcePath: string; links: string[]; background: true };
  'space-folder': PathRequest;
  'space-list': PathRequest & { background: true; spaceCursor?: string };
  'space-clear': PathRequest;
  'space-open': PathRequest & { sourcePath: string };
  'open-docx-original': { expectedVersion: string; name: string };
  'link-target': { path?: string; link?: string; action: 'inspect' | 'internal' | 'default' | 'choose' | 'reveal' | 'copy' | 'pick-file' | 'pick-folder'; absoluteLink?: boolean };
  'pick-folder': { path?: never };
  'scan-folder': PathRequest;
  'cancel-scan': PathRequest;
  'unwatch-folder': PathRequest;
  'disconnect-folder': PathRequest;
  'restore-folder': PathRequest & { restoreToken: string };
  'show-file': PathRequest;
  'show-folder': PathRequest;
  'copy-path': PathRequest;
  read: PathRequest & { encoding?: string; background?: boolean };
  stat: PathRequest & { background?: boolean };
  'original-stat': PathRequest & { background?: boolean };
  'original-read': PathRequest & { expectedVersion?: string; background?: boolean };
  'original-pick': { path?: never };
  save: PathRequest & SaveFields & { expectedVersion: string };
  'save-as': SaveFields & { path?: string; expectedVersion?: string; readOnlyAssetSource?: string };
  'save-status': { targetRequestId: string; source: NonNullable<SaveFields['source']> };
  'cancel-save-selection': { targetRequestId: string; source: NonNullable<SaveFields['source']> };
  'save-restart-status': {
    source: NonNullable<SaveFields['source']>; previousSave: NativeSaveIdentity; submittedDigest: string;
    occupiedPaths?: string[]; path?: string; expectedVersion?: string; acknowledge?: boolean;
  };
  'save-ack': { targetRequestId: string; source: NonNullable<SaveFields['source']> };
  'insert-image': PathRequest & { imageBase64?: string };
  'read-image': PathRequest & { link: string };
  'locate-image': PathRequest & { link: string };
  'confirm-image': PathRequest & { link: string };
  'export-html': ExportFields;
  'export-pdf': ExportFields;
  'export-excerpts': ExportFields;
  'export-markdown': ExportFields;
  'preview-pdf': ExportFields;
};
export type NativeFileOperation = keyof NativeFileRequests;
export type NativeDocument = OpenDocument &
  Required<FileMetadata> & { filePath: string; assetRoot: string };
type Acknowledgement = { content: string };
type ExportResult = Acknowledgement & { filePath: string };
export type NativeOriginalFile = {
  name: string;
  filePath: string;
  byteVersion: string;
  byteLength: number;
  mediaType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  base64: string;
};
export const NATIVE_ORIGINAL_MAX_BYTES = 32 * 1024 * 1024;
export type NativeSaveIdentity = { originalRequestId: string; hostSessionId: string; frontendEpoch: string; ownerId: string };
export type NativeSaveSource = { token: string; epoch: string; path: string; ownerId: string; documentOwner: string };
export type NativeSaveMetadata = Omit<NativeDocument, 'content'> & { sourceToken: string; sourceEpoch: string; sourceOwner: string; sourceHostSessionId: string };
export type NativeSaveReceipt = NativeSaveIdentity & {
  state: 'unknown' | 'in-flight' | 'terminal';
  selection?: 'choosing' | 'checking' | 'cancelling';
  submittedContentDigest: string | null; savedContentDigest: string | null;
  ok: boolean | null; result: NativeSaveMetadata | null; source: NativeSaveSource | null;
  code: string | null; errorTruncated: boolean; error: string | null;
  recoveryPath: string | null; outputPath: string | null;
  outputOutcome: 'not-committed' | 'committed-with-recovery' | 'committed-unverified' | 'unknown' | null;
};
export type NativeFileResults = {
  'space-read': { files: Array<
    { path: string; content: string; fragment: string; version: string; error?: never }
    | { path: string; error: string }
  > };
  'space-folder': { root: string | null };
  'space-list': { roots: string[]; paths: string[]; skipped: number; inaccessible?: number; limited: boolean; next?: string | null };
  'space-clear': { cleared: true };
  'space-open': { filePath: string };
  'open-docx-original': { content: string; outcome: 'cancelled' | 'handed-off' | 'chooser-returned' };
  'link-target': { content: string; outcome: 'info' | 'internal' | 'handed-off' | 'chooser-returned' | 'cancelled' | 'copied' | 'picked'; info?: NativeLocalLinkInfo; href?: string };
  'pick-folder': Acknowledgement & { root: string };
  'scan-folder': FolderScan;
  'cancel-scan': Acknowledgement;
  'unwatch-folder': Acknowledgement;
  'disconnect-folder': Acknowledgement & { restoreToken: string };
  'restore-folder': Acknowledgement;
  'show-file': Acknowledgement;
  'show-folder': Acknowledgement;
  'copy-path': Acknowledgement;
  read: NativeDocument;
  stat: { filePath: string; exists: boolean; fileVersion: string | null };
  'original-stat': { filePath: string; exists: boolean; byteVersion: string | null; byteLength: number | null };
  'original-read': NativeOriginalFile;
  'original-pick': NativeOriginalFile;
  save: NativeDocument;
  'save-as': NativeDocument;
  'save-status': NativeSaveReceipt;
  'cancel-save-selection': NativeSaveReceipt;
  'save-restart-status': { status:'unknown'|'active'|'not-committed'|'acknowledged' }
    | { status:'saved'; saved:NativeDocument & Pick<NativeSaveMetadata,'sourceToken'|'sourceEpoch'|'sourceOwner'|'sourceHostSessionId'> };
  'save-ack': Acknowledgement & { acknowledged: boolean };
  'insert-image': { relativePath: string; filePath: string };
  'read-image': Acknowledgement & { dataUrl: string };
  'locate-image': { relativePath: string | null };
  'confirm-image': Acknowledgement;
  'export-html': ExportResult;
  'export-pdf': ExportResult;
  'export-excerpts': ExportResult;
  'export-markdown': ExportResult;
  'preview-pdf': ExportResult & { previewBytes?: number };
};
export type NativeFileRequest<
  K extends NativeFileOperation = NativeFileOperation,
> = {
  [O in K]: { operation: O } & NativeFileRequests[O];
}[K];

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const nonempty = (value: unknown): value is string =>
  text(value) && value.length > 0;
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(text);
const hasControl = (value: string) => {
  for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) < 32) return true;
  return false;
};
const spacePath = (value: unknown): value is string =>
  nonempty(value) && value.length <= 32767 && !hasControl(value) &&
  /^[a-z]:[\\/]/i.test(value) && !/[:<>"|?*]/.test(value.slice(2)) &&
  !value.split(/[\\/]/).some(part => part === '.' || part === '..');
const spaceMarkdown = (value: unknown) => spacePath(value) && /\.(md|markdown)$/i.test(value);

const originalPath = (value: unknown): value is string =>
  nonempty(value) && value.length <= 32767 &&
  !hasControl(value) && !/[<>"|?*]/.test(value) &&
  (/^[a-z]:[\\/]/i.test(value)
    ? !value.slice(2).includes(':')
    : /^\\\\[^\\/]+[\\/][^\\/]+[\\/]/.test(value) && !value.includes(':')) &&
  !value.split(/[\\/]/).some(part => part === '.' || part === '..') &&
  /\.(pdf|png|jpe?g|webp)$/i.test(value);
const byteVersion = (value: unknown): value is string =>
  text(value) && /^[a-f0-9]{64}$/.test(value);
const byteLength = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

// A linear scan avoids repeated regex groups over up to 44 MiB of bridge data.
// Check canonical padding and decoded length before any caller allocates bytes.
function originalBase64(value: unknown, length: number, mediaType: string) {
  if (!text(value) || length <= 0 || length > NATIVE_ORIGINAL_MAX_BYTES ||
      value.length !== Math.ceil(length / 3) * 4) return false;
  const padding = (3 - length % 3) % 3;
  const end = value.length - padding;
  const prefix: number[] = [];
  let bits = 0; let buffer = 0; let last = 0;
  for (let index = 0; index < end; index++) {
    const code = value.charCodeAt(index);
    const digit = code >= 65 && code <= 90 ? code - 65
      : code >= 97 && code <= 122 ? code - 71
      : code >= 48 && code <= 57 ? code + 4 : code === 43 ? 62 : code === 47 ? 63 : -1;
    if (digit < 0) return false;
    last = digit;
    if (prefix.length < 12) {
      buffer = (buffer << 6) | digit; bits += 6;
      if (bits >= 8) { bits -= 8; prefix.push((buffer >> bits) & 255); }
    }
  }
  for (let index = end; index < value.length; index++) if (value.charCodeAt(index) !== 61) return false;
  if ((padding === 2 && (last & 15) !== 0) || (padding === 1 && (last & 3) !== 0)) return false;
  const starts = (bytes: number[], offset = 0) => bytes.every((byte, index) => prefix[offset + index] === byte);
  return mediaType === 'application/pdf' ? starts([37, 80, 68, 70, 45])
    : mediaType === 'image/png' ? starts([137, 80, 78, 71, 13, 10, 26, 10])
    : mediaType === 'image/jpeg' ? starts([255, 216, 255])
    : mediaType === 'image/webp' && starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8);
}
const original = (value: Record<string, unknown>) =>
  nonempty(value.name) && value.name.length <= 1000 && !hasControl(value.name) && !/[\\/]/.test(value.name) &&
  originalPath(value.filePath) && value.filePath.split(/[\\/]/).at(-1) === value.name &&
  byteVersion(value.byteVersion) && byteLength(value.byteLength) && text(value.mediaType) &&
  ({ pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' } as Record<string, string>)[value.filePath.split('.').at(-1)!.toLowerCase()] === value.mediaType &&
  originalBase64(value.base64, value.byteLength, value.mediaType);
const document = (value: Record<string, unknown>) =>
  nonempty(value.name) &&
  text(value.content) &&
  nonempty(value.filePath) &&
  nonempty(value.assetRoot) &&
  nonempty(value.fileVersion) &&
  text(value.encoding) &&
  [
    'utf-8',
    'utf-8-bom',
    'utf-16le',
    'utf-16be',
    'utf-16le-no-bom',
    'utf-16be-no-bom',
    'gb18030',
  ].includes(value.encoding) &&
  text(value.lineEnding) &&
  ['crlf', 'lf', 'cr', 'mixed', 'none'].includes(value.lineEnding) &&
  (value.fileKind === 'markdown' || value.fileKind === 'text');

/** Matches ReaderForm.HandleFileRequest / DocumentFiles, including preview's empty destination. */
export function isNativeFileResult<K extends NativeFileOperation>(
  operation: K,
  result: unknown,
): result is NativeFileResults[K] {
  if (!object(result)) return false;
  switch (operation) {
    case 'space-read':
      return Array.isArray(result.files) && result.files.length > 0 && result.files.length <= 16 &&
        result.files.every(item => object(item) && text(item.path) && item.path.length <= 32767 &&
          (nonempty(item.error) ? item.content === undefined && item.version === undefined :
            item.error === undefined && spaceMarkdown(item.path) && text(item.fragment) &&
            byteVersion(item.version) && text(item.content) && item.content.length <= 2097152));
    case 'space-folder':
      return result.root === null || (spacePath(result.root) && result.root.length > 3);
    case 'space-list':
      return Array.isArray(result.roots) && result.roots.length <= 32 &&
        result.roots.every(root => spacePath(root) && root.length > 3) &&
        Array.isArray(result.paths) && result.paths.length <= 1024 && result.paths.every(spaceMarkdown) &&
        result.paths.reduce((sum, path) => sum + path.length, 0) <= 256 * 1024 &&
        (result.next == null || (text(result.next) && /^[a-f0-9]{32}$/.test(result.next))) &&
        (result.inaccessible === undefined || byteLength(result.inaccessible)) &&
        byteLength(result.skipped) && typeof result.limited === 'boolean';
    case 'space-clear':
      return result.cleared === true;
    case 'space-open':
      return spaceMarkdown(result.filePath);
    case 'save-restart-status':
      return result.status === 'saved' ? object(result.saved) && document(result.saved) &&
        ['sourceToken','sourceEpoch','sourceOwner','sourceHostSessionId'].every(key => nonempty((result.saved as Record<string,unknown>)[key])) :
        text(result.status) && ['unknown','active','not-committed','acknowledged'].includes(result.status);
    case 'save-ack': return text(result.content) && typeof result.acknowledged === 'boolean';
    case 'cancel-save-selection':
    case 'save-status': {
      if (result.selection !== undefined && (result.state !== 'in-flight' || typeof result.selection !== 'string' ||
        !['choosing', 'checking', 'cancelling'].includes(result.selection))) return false;
      const identity = ['originalRequestId', 'hostSessionId', 'frontendEpoch', 'ownerId'];
      if (!identity.every(key => nonempty(result[key]) && (result[key] as string).length <= 128) ||
        typeof result.state !== 'string' || !['unknown', 'in-flight', 'terminal'].includes(result.state) || typeof result.errorTruncated !== 'boolean' ||
        !['code', 'error', 'recoveryPath', 'outputPath'].every(key => result[key] === null || typeof result[key] === 'string') ||
        result.outputOutcome !== null && (typeof result.outputOutcome !== 'string' || !['not-committed', 'committed-with-recovery', 'committed-unverified', 'unknown'].includes(result.outputOutcome))) return false;
      const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
      if (result.state === 'unknown') return result.ok === null && result.result === null && result.source === null && result.submittedContentDigest === null && result.savedContentDigest === null;
      if (!digest(result.submittedContentDigest)) return false;
      if (result.state === 'in-flight') return result.ok === null && result.result === null && result.source === null && result.savedContentDigest === null;
      if (result.source !== null && (!object(result.source) || !['token', 'epoch', 'path', 'ownerId', 'documentOwner'].every(key => nonempty((result.source as Record<string, unknown>)[key])) || result.source.epoch !== result.frontendEpoch || result.source.documentOwner !== result.ownerId)) return false;
      if (result.ok === false) return result.result === null && result.savedContentDigest === null && nonempty(result.code);
      if (result.ok !== true || !digest(result.savedContentDigest) || !object(result.result) || !result.source) return false;
      return document({ ...result.result, content: '' }) && String(result.result.filePath).replaceAll('\\', '/').toLowerCase() === String(result.source.path).replaceAll('\\', '/').toLowerCase() && result.result.sourceToken === result.source.token && result.result.sourceEpoch === result.frontendEpoch && result.result.sourceOwner === result.source.ownerId && result.result.sourceHostSessionId === result.hostSessionId;
    }
    case 'open-docx-original':
      return text(result.content) && text(result.outcome) && ['cancelled', 'handed-off', 'chooser-returned'].includes(result.outcome);
    case 'link-target':
      return text(result.content) && text(result.outcome) && ['info', 'internal', 'handed-off', 'chooser-returned', 'cancelled', 'copied', 'picked'].includes(result.outcome)
        && (result.outcome === 'cancelled' || (object(result.info) && nonempty(result.info.path) && result.info.path.length <= 32767 && !hasControl(result.info.path)
          && text(result.info.kind) && ['file', 'folder', 'blocked', 'missing', 'unavailable'].includes(result.info.kind)
          && text(result.info.association) && ['none', 'self', 'other'].includes(result.info.association)
          && typeof result.info.parentExists === 'boolean' && typeof result.info.textReadable === 'boolean' && typeof result.info.ignoredQuery === 'boolean'
          && text(result.info.fragment) && (result.info.code == null || text(result.info.code)) && (result.href === undefined || text(result.href))));
    case 'original-read':
    case 'original-pick':
      return original(result);
    case 'original-stat':
      return originalPath(result.filePath) && typeof result.exists === 'boolean' &&
        (result.exists ? byteVersion(result.byteVersion) && byteLength(result.byteLength)
          : result.byteVersion === null && result.byteLength === null);
    case 'read':
    case 'save':
    case 'save-as':
      return document(result);
    case 'scan-folder':
      return (
        nonempty(result.root) &&
        Array.isArray(result.documents) &&
        result.documents.every(
          (entry) =>
            object(entry) && nonempty(entry.name) && nonempty(entry.filePath),
        ) &&
        strings(result.skipped) &&
        Number.isSafeInteger(result.hidden) &&
        (result.hidden as number) >= 0 &&
        typeof result.complete === 'boolean'
      );
    case 'stat':
      return (
        nonempty(result.filePath) &&
        typeof result.exists === 'boolean' &&
        (result.exists
          ? nonempty(result.fileVersion)
          : result.fileVersion === null)
      );
    case 'insert-image':
      return nonempty(result.relativePath) && nonempty(result.filePath);
    case 'locate-image':
      return result.relativePath === null || nonempty(result.relativePath);
    case 'confirm-image':
      return text(result.content);
    case 'pick-folder':
      return text(result.content) && nonempty(result.root);
    case 'disconnect-folder':
      return text(result.content) && nonempty(result.restoreToken);
    case 'read-image':
      return (
        text(result.content) &&
        text(result.dataUrl) &&
        /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]*={0,2}$/i.test(
          result.dataUrl,
        )
      );
    case 'export-html':
    case 'export-pdf':
    case 'export-excerpts':
    case 'export-markdown':
      return text(result.content) && nonempty(result.filePath);
    case 'preview-pdf':
      return text(result.content) && result.filePath === '' && (result.previewBytes === undefined ||
        typeof result.previewBytes === 'number' && Number.isInteger(result.previewBytes) && result.previewBytes >= 5 && result.previewBytes <= 128 * 1024 * 1024);
    case 'cancel-scan':
    case 'unwatch-folder':
    case 'restore-folder':
    case 'show-file':
    case 'show-folder':
    case 'copy-path':
      return text(result.content);
    default:
      return false;
  }
}
