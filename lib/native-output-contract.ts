// Output-only exact-byte protocol. Existing UTF-8 file exports keep their contract.
export const OUTPUT_PROTOCOL = 1 as const;
export const OUTPUT_FORMATS = ['docx', 'epub', 'csv'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];
export const OUTPUT_LIMITS = {
  maxChunkBytes: 256 * 1024,
  maxArtifactBytes: 32 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxItems: 4,
  maxTasks: 64,
} as const;
export const OUTPUT_OPERATIONS = ['capabilities', 'begin', 'write', 'seal', 'commit', 'status', 'cancel', 'release'] as const;
export type OutputOperation = typeof OUTPUT_OPERATIONS[number];
export type OutputContext = {
  taskId: string;
  epoch: number;
  snapshotKey: string;
  documentId: string;
  side: string;
  format: OutputFormat;
  byteLength: number;
  byteVersion: string;
};
export type OutputCapabilities = {
  protocol: 1;
  hostSessionId: string;
  operations: OutputOperation[];
  formats: OutputFormat[];
  maxChunkBytes: number;
  maxArtifactBytes: number;
  maxTotalBytes: number;
  maxItems: number;
  maxTasks: number;
};
export type OutputUpload = { uploadToken: string; nextOffset: number; context: OutputContext };
export type OutputArtifact = { artifactId: string; context: OutputContext; format: OutputFormat; byteLength: number; byteVersion: string };
export type OutputOutcome = 'not-committed' | 'committed' | 'committed-with-recovery' | 'committed-unverified' | 'unknown';
export type OutputCommit = {
  commitKey: string;
  artifactId: string;
  snapshotKey: string;
  byteLength: number;
  byteVersion: string;
  phase: 'selecting' | 'staging' | 'committing' | 'terminal';
  outcome?: OutputOutcome | null;
  outputPath?: string | null;
  recoveryPath?: string | null;
  code?: string | null;
  cleanupCode?: string | null;
};
export type OutputRequests = {
  capabilities: Record<string, never>;
  begin: { context: OutputContext };
  write: { uploadToken: string; offset: number; base64: string };
  seal: { uploadToken: string };
  commit: { artifactId: string; snapshotKey: string; commitKey: string; suggestedName: string; sourcePaths: string[]; occupiedPaths: string[] };
  status: { commitKey: string };
  cancel: { taskId: string; epoch: number };
  release: { artifactId: string };
};
export type OutputResults = {
  capabilities: OutputCapabilities;
  begin: OutputUpload;
  write: { uploadToken: string; nextOffset: number };
  seal: OutputArtifact;
  commit: OutputCommit;
  status: OutputCommit;
  cancel: { taskId: string; epoch: number; cancelled: true };
  release: { artifactId: string; released: true };
};

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: ObjectValue, required: string[], optional: string[] = []) => required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const text = (value: unknown, max = 128): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !Array.from(value).some(character => character.charCodeAt(0) < 32);
const integer = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const path = (value: unknown) => value === undefined || value === null || text(value, 32768);
const nullable = (value: unknown) => value === undefined || value === null;
const outcomes: readonly string[] = ['not-committed', 'committed', 'committed-with-recovery', 'committed-unverified', 'unknown'];

export function isOutputContext(value: unknown): value is OutputContext {
  return object(value) && exact(value, ['taskId', 'epoch', 'snapshotKey', 'documentId', 'side', 'format', 'byteLength', 'byteVersion']) &&
    ['taskId', 'snapshotKey', 'documentId', 'side'].every(key => text(value[key])) &&
    integer(value.epoch, 2147483647) && OUTPUT_FORMATS.includes(value.format as OutputFormat) && integer(value.byteLength, OUTPUT_LIMITS.maxArtifactBytes) && value.byteLength > 0 && digest(value.byteVersion);
}
export function isOutputCapabilities(value: unknown): value is OutputCapabilities {
  if (!object(value) || !exact(value, ['protocol', 'hostSessionId', 'operations', 'formats', ...Object.keys(OUTPUT_LIMITS)])) return false;
  return value.protocol === OUTPUT_PROTOCOL && text(value.hostSessionId) &&
    Array.isArray(value.operations) && value.operations.length === OUTPUT_OPERATIONS.length && OUTPUT_OPERATIONS.every(operation => (value.operations as unknown[]).includes(operation)) &&
    Array.isArray(value.formats) && value.formats.length > 0 && value.formats.length <= OUTPUT_FORMATS.length && new Set(value.formats).size === value.formats.length && value.formats.every(format => OUTPUT_FORMATS.includes(format as OutputFormat)) &&
    Object.entries(OUTPUT_LIMITS).every(([key, max]) => integer(value[key], max) && (value[key] as number) > 0);
}
function isCommit(value: unknown): value is OutputCommit {
  if (!object(value) || !exact(value, ['commitKey', 'artifactId', 'snapshotKey', 'byteLength', 'byteVersion', 'phase'], ['outcome', 'outputPath', 'recoveryPath', 'code', 'cleanupCode']) ||
    !['commitKey', 'artifactId', 'snapshotKey'].every(key => text(value[key])) || !integer(value.byteLength, OUTPUT_LIMITS.maxArtifactBytes) || value.byteLength === 0 || !digest(value.byteVersion) ||
    !path(value.outputPath) || !path(value.recoveryPath) || !(nullable(value.code) || text(value.code)) || !(nullable(value.cleanupCode) || text(value.cleanupCode))) return false;
  if (value.phase !== 'terminal') return ['selecting', 'staging', 'committing'].includes(String(value.phase)) && nullable(value.outcome);
  return outcomes.includes(String(value.outcome)) &&
    (!['committed', 'committed-with-recovery', 'committed-unverified'].includes(String(value.outcome)) || text(value.outputPath, 32768)) &&
    (value.outcome !== 'committed-with-recovery' || text(value.recoveryPath, 32768));
}
export function isOutputResult<K extends OutputOperation>(operation: K, value: unknown): value is OutputResults[K] {
  if (operation === 'capabilities') return isOutputCapabilities(value);
  if (operation === 'commit' || operation === 'status') return isCommit(value);
  if (!object(value)) return false;
  if (operation === 'begin') return exact(value, ['uploadToken', 'nextOffset', 'context']) && text(value.uploadToken) && isOutputContext(value.context) && integer(value.nextOffset, value.context.byteLength);
  if (operation === 'write') return exact(value, ['uploadToken', 'nextOffset']) && text(value.uploadToken) && integer(value.nextOffset, OUTPUT_LIMITS.maxArtifactBytes);
  if (operation === 'seal') return exact(value, ['artifactId', 'context', 'format', 'byteLength', 'byteVersion']) && text(value.artifactId) && isOutputContext(value.context) &&
    value.format === value.context.format && value.byteLength === value.context.byteLength && value.byteVersion === value.context.byteVersion;
  if (operation === 'cancel') return exact(value, ['taskId', 'epoch', 'cancelled']) && text(value.taskId) && integer(value.epoch, 2147483647) && value.cancelled === true;
  return exact(value, ['artifactId', 'released']) && text(value.artifactId) && value.released === true;
}

export function isOutputRequest<K extends OutputOperation>(operation: K, value: unknown): value is OutputRequests[K] {
  if (!object(value)) return false;
  if (operation === 'capabilities') return exact(value, []);
  if (operation === 'begin') return exact(value, ['context']) && isOutputContext(value.context);
  if (operation === 'write') return exact(value, ['uploadToken', 'offset', 'base64']) && text(value.uploadToken) && integer(value.offset, OUTPUT_LIMITS.maxArtifactBytes) &&
    typeof value.base64 === 'string' && value.base64.length > 0 && value.base64.length <= Math.ceil(OUTPUT_LIMITS.maxChunkBytes / 3) * 4 &&
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.base64) &&
    value.base64.length / 4 * 3 - (value.base64.endsWith('==') ? 2 : value.base64.endsWith('=') ? 1 : 0) <= OUTPUT_LIMITS.maxChunkBytes &&
    (!value.base64.endsWith('==') || 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(value.base64.at(-3)!) % 16 === 0) &&
    (!value.base64.endsWith('=') || value.base64.endsWith('==') || 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(value.base64.at(-2)!) % 4 === 0);
  if (operation === 'seal') return exact(value, ['uploadToken']) && text(value.uploadToken);
  if (operation === 'commit') return exact(value, ['artifactId', 'snapshotKey', 'commitKey', 'suggestedName', 'sourcePaths', 'occupiedPaths']) &&
    ['artifactId', 'snapshotKey', 'commitKey'].every(key => text(value[key])) && text(value.suggestedName, 255) &&
    ['sourcePaths', 'occupiedPaths'].every(key => Array.isArray(value[key]) && value[key].length <= 1024 && value[key].every((entry: unknown) => text(entry, 32768)));
  if (operation === 'status') return exact(value, ['commitKey']) && text(value.commitKey);
  if (operation === 'cancel') return exact(value, ['taskId', 'epoch']) && text(value.taskId) && integer(value.epoch, 2147483647);
  return exact(value, ['artifactId']) && text(value.artifactId);
}
