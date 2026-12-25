import { requestNativeFile, type FileBridge } from '../lib/native-files';
import type { NativeDocument } from '../lib/native-file-contract';

// Compile-only contract examples; this function is never invoked.
export function nativeFileTypeExamples(bridge: FileBridge) {
  const document: Promise<NativeDocument> = requestNativeFile(bridge, { operation: 'read', path: 'document.md' });
  // @ts-expect-error read requires the authorized file path
  void requestNativeFile(bridge, { operation: 'read' });
  // @ts-expect-error save requires a loaded revision
  void requestNativeFile(bridge, { operation: 'save', path: 'document.md', content: '' });
  // @ts-expect-error pick-folder does not accept a file path
  void requestNativeFile(bridge, { operation: 'pick-folder', path: 'document.md' });
  // @ts-expect-error folder restoration requires its original token
  void requestNativeFile(bridge, { operation: 'restore-folder', path: 'folder' });
  // @ts-expect-error result type parameters cannot be chosen by callers
  void requestNativeFile<{ forged: boolean }>(bridge, { operation: 'read', path: 'document.md' });
  // @ts-expect-error old relink belongs to the owner-bound source picker protocol
  void requestNativeFile(bridge, { operation: 'relink' });
  // @ts-expect-error an in-flight write cannot be abandoned as a cancelled read
  void requestNativeFile(bridge, { operation: 'save', path: 'document.md', content: '', expectedVersion: 'v1' }, new AbortController().signal);
  return document;
}
