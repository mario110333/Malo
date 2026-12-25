import type { NativeFileRequests } from './native-file-contract';
import { requestNativeFile, type FileBridge } from './native-files';

const limit = 128 * 1024 * 1024;
const chunk = 256 * 1024;

/**
 * Preview never asks for a destination. Accept only this request's ordered
 * stream and seal it on the final receipt. Keep the native close observer
 * until PrintToPdf has settled even if the reader discards the result.
 */
export async function previewPdf(bridge: FileBridge, request: NativeFileRequests['preview-pdf'], signal: AbortSignal) {
  signal.throwIfAborted();
  const requestId = crypto.randomUUID();
  const parts: BlobPart[] = [];
  let length = 0, invalid = false;
  const discard = () => { invalid = true; parts.length = 0; };
  const chunkReceived = ({data}: MessageEvent) => {
    if (invalid || data?.type !== 'pdf-preview-chunk' || data.requestId !== requestId) return;
    if (data.offset !== length || typeof data.base64 !== 'string' || !data.base64 ||
        data.base64.length > Math.ceil(chunk / 3) * 4 || parts.length >= 2048) return discard();
    try {
      const value = atob(data.base64);
      if (!value.length || value.length > chunk || length + value.length > limit) return discard();
      const bytes = new Uint8Array(value.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = value.charCodeAt(i);
      length += bytes.byteLength;
      parts.push(bytes);
    } catch { discard(); }
  };
  bridge.addEventListener('message', chunkReceived);
  signal.addEventListener('abort', discard, {once: true});
  try {
    const result = await requestNativeFile(bridge, { ...request, operation: 'preview-pdf' }, undefined, requestId);
    signal.throwIfAborted();
    if (invalid || length < 5 || result.previewBytes !== length) throw new Error('preview-incomplete');
    const bytes = new Blob(parts, {type: 'application/pdf'});
    if (await bytes.slice(0, 5).text() !== '%PDF-') throw new Error('preview-incomplete');
    signal.throwIfAborted();
    return bytes;
  } finally {
    bridge.removeEventListener('message', chunkReceived);
    signal.removeEventListener('abort', discard);
    discard();
  }
}
