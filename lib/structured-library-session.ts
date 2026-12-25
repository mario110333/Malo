import type { DraftSnapshot } from './structured-draft-store';
import type { StructuredWorkspaceState } from './structured-workspace-state';
import type { ReaderDocument } from './documents';
import { withStructuredWorking } from './library-structured';
import type { OriginalTextLocator } from './original-text-selection';
export type { OriginalTextLocator } from './original-text-selection';

// This bridge contains no editor/runtime imports. The active lazy workspace
// owns one view; file and close commands capture it before persistence.
type Lease = {
  documentId: string;
  snapshot: () => DraftSnapshot;
  view?: () => StructuredWorkspaceState;
  busy: () => boolean;
  command: (name: string) => boolean;
  reveal?: (blockId: string) => boolean;
  revealOriginal?: (target: OriginalTextLocator) => Promise<boolean>;
};
let active: Lease | null = null;
const listeners = new Set<() => void>();
export function subscribeStructuredSession(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function structuredSessionReady(documentId: string) {
  return active?.documentId === documentId;
}
export function registerStructuredLibrarySession(lease: Lease) {
  active = lease;
  for (const notify of listeners) notify();
  return () => {
    if (active !== lease) return;
    active = null;
    for (const notify of listeners) notify();
  };
}
export function captureStructuredLibraryInput(documentId?: string) {
  if (!active || (documentId && active.documentId !== documentId)) return null;
  if (active.busy()) throw new Error('请完成当前输入或校订操作后重试。');
  return {
    documentId: active.documentId,
    snapshot: structuredClone(active.snapshot()),
    view: active.view?.(),
  };
}
export function mergeStructuredLibraryCapture(
  doc: ReaderDocument,
  captured: ReturnType<typeof captureStructuredLibraryInput>,
) {
  if (!captured || captured.documentId !== doc.id || !doc.structured)
    return doc;
  const updated =
    JSON.stringify(
      (doc.structured.working ?? doc.structured.saved)?.content,
    ) !== JSON.stringify(captured.snapshot.content)
      ? withStructuredWorking(doc, captured.snapshot, Date.now())
      : doc;
  return captured.view &&
    JSON.stringify(captured.view) !== JSON.stringify(updated.structuredView)
    ? { ...updated, structuredView: structuredClone(captured.view) }
    : updated;
}
export function runStructuredLibraryCommand(documentId: string, name: string) {
  return active?.documentId === documentId ? active.command(name) : false;
}
export function revealStructuredLibraryBlock(documentId: string, blockId: string) {
  if (!active || active.documentId !== documentId || active.busy()) return false;
  return active.reveal?.(blockId) ?? false;
}
export function structuredLibrarySessionBusy(documentId?: string): boolean {
  return !!active && (!documentId || active.documentId === documentId) && active.busy();
}
export async function revealStructuredLibraryOriginal(target: OriginalTextLocator): Promise<boolean> {
  const lease = active;
  if (!lease || lease.documentId !== target?.documentId || lease.busy() || !lease.revealOriginal) return false;
  try {
    const revealed = await lease.revealOriginal(target);
    return revealed && active?.revealOriginal === lease.revealOriginal && !active.busy();
  } catch { return false; }
}
