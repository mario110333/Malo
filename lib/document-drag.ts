export const DOCUMENT_DRAG_MIME = 'application/x-moonreader-library';
export type DocumentDragItem = { kind: 'doc' | 'folder'; id: string };
type Payload = { version: 1; session: string; token: string; items: DocumentDragItem[] };
const session = crypto.randomUUID();
let active: { payload: Payload; claimed: boolean } | null = null;
let suppressClickUntil = 0;
export function documentDragItems() { return active?.payload.items ?? []; }
export function documentDragClickSuppressed() { return Date.now() < suppressClickUntil; }
export function allowDocumentDragClick() { if (!active) suppressClickUntil = 0; }
export function endDocumentDrag() {
  if (active) suppressClickUntil = Date.now() + 400;
  active = null;
  window.dispatchEvent(new Event('malo-document-drag-end'));
}
export function beginDocumentDrag(transfer: DataTransfer, items: DocumentDragItem[], label: string) {
  const seen = new Set<string>();
  if (!items.length || items.some(item => { const key = item.kind + ':' + item.id; if (!item.id || !['doc', 'folder'].includes(item.kind) || seen.has(key)) return true; seen.add(key); return false; })) return false;
  const payload: Payload = { version: 1, session, token: crypto.randomUUID(), items: items.map(({ kind, id }) => ({ kind, id })) };
  active = { payload, claimed: false };
  transfer.setData(DOCUMENT_DRAG_MIME, JSON.stringify(payload));
  transfer.effectAllowed = 'copyMove';
  const ghost = document.createElement('div');
  ghost.className = 'document-drag-image'; ghost.textContent = `${label} · ${items.length}`;
  document.body.append(ghost); transfer.setDragImage(ghost, 12, 12);
  requestAnimationFrame(() => ghost.remove());
  return true;
}
export function readDocumentDrag(transfer: Pick<DataTransfer, 'getData'>, exists: (item: DocumentDragItem) => boolean, claim = false): DocumentDragItem[] {
  let value: Payload;
  try { const raw = transfer.getData(DOCUMENT_DRAG_MIME); if (raw.length > 100_000) throw new Error(); value = JSON.parse(raw); } catch { throw new Error('拖拽来源已失效，请重新拖动。'); }
  if (!active || active.claimed || value?.version !== 1 || value.session !== session || value.token !== active.payload.token || JSON.stringify(value.items) !== JSON.stringify(active.payload.items) || value.items.some(item => !exists(item))) throw new Error('拖拽来源已失效，请重新拖动。');
  if (claim) active.claimed = true;
  return value.items.map(item => ({ ...item }));
}
