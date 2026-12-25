import { NativeOutputError, NativeOutputSession } from './native-output';
import type { FileBridge } from './native-files';
import type { ExportSnapshot } from './export-snapshot';
import type { OutputCommit, OutputFormat } from './native-output-contract';

export type BinaryArtifact = Readonly<{ bytes: Blob; byteVersion: string; byteLength: number }>;
/** Exact artifact identity and captured sources, without layout-format fiction. */
export type BinaryOutputSnapshot = Readonly<{
  key: string;
  input: Readonly<{
    doc: Readonly<Pick<ExportSnapshot['input']['doc'], 'id' | 'name' | 'association' | 'sourceLinks'>>;
    context: Readonly<Pick<ExportSnapshot['input']['context'], 'side' | 'sourcePath'>>;
  }>;
  resources: readonly Readonly<Pick<ExportSnapshot['resources'][number], 'source'>>[];
}>;

/** Upload and commit one exact artifact; accepted writes keep their observer. */
export async function saveBinaryOutput(bridge: FileBridge, artifact: BinaryArtifact, snapshot: BinaryOutputSnapshot, occupiedPaths: () => string[], signal: AbortSignal, current: () => boolean, format: OutputFormat, suggestedStem?: string): Promise<OutputCommit> {
  // Capture only the fields consumed by the writer before the first await.
  // The caller still checks its live source revision through current().
  const payload = { ...artifact };
  const captured = { snapshotKey: snapshot.key, documentId: snapshot.input.doc.id, side: snapshot.input.context.side,
    suggestedName: (suggestedStem?.replace(/[<>:"/\\|?*\r\n]/g, '-').trim().slice(0, 200) || snapshot.input.doc.name.replace(/\.[^.]+$/, '').slice(0, 240) || 'document') + '.' + format };
  const sourcePaths = new Set<string>();
  if (snapshot.input.context.sourcePath) sourcePaths.add(snapshot.input.context.sourcePath);
  const origin = snapshot.input.doc.association?.draftSource?.filePath; if (origin) sourcePaths.add(origin);
  for (const link of snapshot.input.doc.sourceLinks ?? []) if (link.path) sourcePaths.add(link.path);
  for (const resource of snapshot.resources) if (resource.source.startsWith('https://moon-file.local/')) {
    const path = new URL(resource.source).searchParams.get('path'); if (path) sourcePaths.add(path);
  }
  const session = await NativeOutputSession.connect(bridge, signal);
  if (!session.capabilities.formats.includes(format)) {
    session.dispose();
    throw new NativeOutputError('output-unsupported-format');
  }
  const context = { taskId: crypto.randomUUID(), epoch: 0, snapshotKey: captured.snapshotKey, documentId: captured.documentId, side: captured.side, format, byteLength: payload.byteLength, byteVersion: payload.byteVersion };
  let sealed: string | undefined, committed = false;
  const ready = () => { signal.throwIfAborted(); if (!current()) throw new Error('export-source-stale'); };
  try {
    ready();
    const upload = await session.request('begin', { context });
    for (let offset = 0; offset < payload.byteLength;) {
      ready();
      const chunk = new Uint8Array(await payload.bytes.slice(offset, offset + session.capabilities.maxChunkBytes).arrayBuffer());
      let binary = ''; for (let start = 0; start < chunk.length; start += 8192) binary += String.fromCharCode(...chunk.subarray(start, start + 8192));
      const result = await session.request('write', { uploadToken: upload.uploadToken, offset, base64: btoa(binary) }); offset = result.nextOffset;
    }
    ready();
    const fixed = await session.request('seal', { uploadToken: upload.uploadToken }); sealed = fixed.artifactId;
    ready();
    const commitKey = crypto.randomUUID();
    const verified = (result: OutputCommit) => {
      if (result.byteLength !== payload.byteLength || result.byteVersion !== payload.byteVersion) throw new NativeOutputError('output-artifact-mismatch', 'unknown');
      return result;
    };
    committed = true;
    try {
      return verified(await session.request('commit', { artifactId: sealed, snapshotKey: captured.snapshotKey, commitKey,
        suggestedName: captured.suggestedName, sourcePaths: [...sourcePaths], occupiedPaths: occupiedPaths() }));
    } catch (error) {
      // Read the original intent; never re-send a write after a missing reply.
      try { return verified(await session.request('status', { commitKey })); }
      catch { throw error instanceof NativeOutputError ? error : new NativeOutputError('output-unconfirmed-commit', 'unknown'); }
    }
  } finally {
    if (!committed) await session.request('cancel', { taskId: context.taskId, epoch: context.epoch }).catch(() => {});
    if (sealed) await session.request('release', { artifactId: sealed }).catch(() => {});
    // An unconfirmed accepted commit remains registered for close protection.
    try { session.dispose(); } catch { /* NativeOutputSession retains its receipt and observer. */ }
  }
}
