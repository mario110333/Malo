// The cache owns immutable editor states, never EditorViews or DOM nodes.
// Both editor bundles use this small module without loading the other bundle.
export type EditorKind = 'source' | 'visual';
import type { LinkDescriptor } from './markdown-link-target';
import type { TextAnchor } from './annotations';
import type { SourceReturnPoint } from './source-viewport';
export type EditorLinkTarget = { documentId: string; kind: EditorKind; session: number; value: string; href: string; token: unknown };
// UTF-16 positions in the LF-normalized source. Never reuse a DOM selection
// or the other engine's cached cursor for a different revision.
export type SwitchSelection = { anchor: number; head: number };
export type EditorSwitchTicket = { readonly id: number; readonly documentId: string; readonly to: EditorKind; readonly value: string; readonly selection?: SwitchSelection };
export type EditorSnapshot = { value: string; save: () => void; literal?: boolean; sourceLine?: number; sourceSelection?: SwitchSelection; undoValue?: () => string | undefined };
export type EditorLease = {
  link?: { capture: (descriptor: LinkDescriptor) => { href: string; token: unknown } | null; apply: (token: unknown, value: string, href: string) => boolean };
  snapshot: () => EditorSnapshot;
  busy: () => 'composition' | 'operation' | 'dialog' | null;
  history?: () => { undo: boolean; redo: boolean };
  saveBoundary?: () => void;
  command?: (name: string, readingAnchor?: TextAnchor) => boolean;
  refresh?: (value: string) => void;
  applyAiParagraph?: (expected: string, from: number, to: number, replacement: string) => boolean;
  applyAiReviewDraft?: (expected: string, next: string) => boolean;
  revealLine?: (line: number) => void;
  markdownInsert?: { capture: () => { token: unknown; value: string }; apply: (token: unknown, value: string, markdown: string) => boolean };
  sourceView?: {
    focus: () => void;
    capture: () => SourceReturnPoint | undefined;
    restore: (point: SourceReturnPoint, signal: AbortSignal, focus: boolean) => boolean;
  };
  sourcePatches?: {
    capture: () => { value: string; revision: number };
    apply: (revision: number, value: string, patches: readonly SourceTextPatch[]) => boolean;
    reveal: (from: number, to?: number) => void;
  };
};
export type SourceTextPatch = { from: number; to: number; before: string; text: string };
export type SourcePatchTarget = { documentId: string; session: number; revision: number; value: string };

/** Only browser completion facts end an input group; elapsed time and blur do not. */
export function createEditorComposition(complete: () => void) {
  let phase: 'idle' | 'active' | 'ending' = 'idle';
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    generation++;
    clearTimeout(timer); timer = undefined;
    phase = 'active';
  };
  const end = () => {
    if (phase === 'idle' || timer !== undefined) return;
    phase = 'ending';
    const expected = generation;
    // The final input/DOM transaction can follow compositionend in the same task.
    timer = setTimeout(() => {
      timer = undefined;
      if (generation !== expected) return;
      try { complete(); }
      finally { if (generation === expected) phase = 'idle'; }
    }, 0);
  };
  return {
    start, end,
    input: (isComposing: boolean | undefined) => {
      // A newer composing input also supersedes an end queued by an older group,
      // including runtimes where the next compositionstart was not delivered.
      if (isComposing === true && phase !== 'active') start();
      else if (isComposing === false) end();
    },
    keyup: (key: string, isComposing: boolean) => {
      if (!isComposing && (key === 'Escape' || key === 'Enter' || key === ' ')) end();
    },
    busy: () => phase !== 'idle',
    dispose: () => { generation++; clearTimeout(timer); timer = undefined; phase = 'idle'; },
  };
}

type Cached = { kind: EditorKind; value: string; state: unknown };
const cache = new Map<string, Map<EditorKind, Cached>>();
const seeds = new Map<string, { kind: EditorKind; value: string; previous: string }>();
const MAX_DOCUMENTS = 8;
const retained = new Map<string, number>();

// A space visit can outlast the recency window. Protect its original panes
// inside the same bound. Removal and disk replacement still discard state.
export function retainEditorStates(documentIds: readonly string[]) {
  const ids = new Set(documentIds);
  for (const id of ids) retained.set(id, (retained.get(id) ?? 0) + 1);
  return () => {
    for (const id of ids) {
      const n = retained.get(id) ?? 0;
      if (n > 1) retained.set(id, n - 1);
      else retained.delete(id);
    }
    ids.clear();
  };
}
let allowedIds: Set<string> | null = null;
let clearPreparedDocuments: (() => void) | null = null;
let active: { documentId: string; kind: EditorKind; lease: EditorLease; session: number } | null = null;
let nextSession = 0;
let nextTicket = 0;
const pending = new Map<number, {
  ticket: EditorSwitchTicket;
  resolve: (ready: boolean) => void;
  promise: Promise<boolean>;
  timeout?: ReturnType<typeof setTimeout>;
  readyTimer?: ReturnType<typeof setTimeout>;
  ready: boolean;
}>();
const completed = new Map<number, boolean>();
const pendingInputs = new Map<string, Promise<void>>();
export function registerBodyInput(documentId: string, complete: Promise<void>) {
  const previous = [...pendingInputs.values()];
  pendingInputs.set(documentId, complete);
  return { previous, finish: () => {if (pendingInputs.get(documentId) === complete) pendingInputs.delete(documentId);} };
}
export function hasBodyInput() { return pendingInputs.size > 0; }
export async function settleBodyInput(documentId?: string, receiving?: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const inputs = documentId === undefined ? [...pendingInputs.values()] : [pendingInputs.get(documentId)].filter((input): input is Promise<void> => !!input);
    await Promise.race([Promise.all(inputs.filter(input => input !== receiving)),new Promise<never>((_,reject) => {
      timer = setTimeout(() => reject(new Error('输入尚未提交，请完成当前输入后重试。')),3000);
    })]);
  } finally {clearTimeout(timer);}
}

export function pruneEditorSessions(documentIds: readonly string[]) {
  const nextIds = new Set(documentIds);
  if (allowedIds && [...allowedIds].some(id => !nextIds.has(id))) clearPreparedDocuments?.();
  allowedIds = nextIds;
  for (const id of cache.keys()) if (!allowedIds.has(id)) cache.delete(id);
  for (const id of seeds.keys()) if (!allowedIds.has(id)) seeds.delete(id);
  for (const item of pending.values())
    if (!allowedIds.has(item.ticket.documentId)) settle(item, false);
}

export function registerPreparedDocumentCleanup(clear: () => void) {
  clearPreparedDocuments = clear;
}

export function saveEditorState<T>(kind: EditorKind, documentId: string, value: string, state: T) {
  if (allowedIds && !allowedIds.has(documentId)) return;
  let entries = cache.get(documentId);
  if (!entries) entries = new Map();
  entries.set(kind, { kind, value, state });
  cache.delete(documentId);
  cache.set(documentId, entries);
  if (cache.size > MAX_DOCUMENTS) {
    const oldest = cache.keys().next().value!;
    const victim = retained.size
      ? [...cache.keys()].find(id => !retained.has(id))
      : oldest;
    cache.delete(victim ?? oldest);
  }
}

export function getEditorState<T>(kind: EditorKind, documentId: string): { value: string; state: T } | null {
  const entry = cache.get(documentId)?.get(kind);
  return entry ? { value: entry.value, state: entry.state as T } : null;
}

export function seedEditorHistory(kind: EditorKind, documentId: string, value: string, previous: string) {
  if (value === previous || getEditorState(kind, documentId)) return;
  seeds.set(documentId, { kind, value, previous });
}

export function getEditorHistorySeed(kind: EditorKind, documentId: string, value: string): string | null {
  const seed = seeds.get(documentId);
  return seed?.kind === kind && seed.value === value ? seed.previous : null;
}

export function registerEditorSession(kind: EditorKind, documentId: string, lease: EditorLease) {
  const registration = { kind, documentId, lease, session: ++nextSession };
  active = registration;
  notifyEditorCommands();
  return () => { if (active === registration) { active = null; notifyEditorCommands(); } };
}

export function notifyEditorCommands() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('malo-editor-commands'));
}
export function editorCommands(documentId: string) {
  return active?.documentId === documentId ? active.lease.history?.() ?? { undo: false, redo: false } : { undo: false, redo: false };
}
let cachedSourceBoundary: ((id: string) => void) | undefined;
export function registerCachedSourceBoundary(boundary: (id: string) => void) { cachedSourceBoundary = boundary; }
export function markEditorSaveBoundary(id: string) {
  if (active?.documentId === id && active.kind === 'source' && active.lease.saveBoundary) active.lease.saveBoundary();
  else cachedSourceBoundary?.(id);
}
export function runEditorCommand(documentId: string, name: string, readingAnchor?: TextAnchor) {
  return active?.documentId === documentId && !active.lease.busy() ? active.lease.command?.(name, readingAnchor) ?? false : false;
}
export function editorValue(documentId: string) { return active?.documentId === documentId ? active.lease.snapshot().value : undefined; }
export function activeSourceView() { return active?.kind === 'source' ? active.lease.sourceView : undefined; }
export function activeEditorDocument() { return active?.documentId; }
export function activeEditorKind(documentId: string) { return active?.documentId === documentId ? active.kind : undefined; }
export function revealEditorLine(documentId: string, line: number) { if (active?.documentId === documentId) active.lease.revealLine?.(line); }
export type MarkdownInsertionTarget = { documentId: string; kind: EditorKind; session: number; token: unknown; value: string };
export function captureMarkdownInsertion(documentId: string): MarkdownInsertionTarget | null {
  if (active?.documentId !== documentId || active.lease.busy() || !active.lease.markdownInsert) return null;
  return { documentId, kind: active.kind, session: active.session, ...active.lease.markdownInsert.capture() };
}
export function applyMarkdownInsertion(target: MarkdownInsertionTarget, markdown: string) {
  return !!markdown.trim() && markdown.length <= 200_000 && active?.documentId === target.documentId && active.session === target.session && !active.lease.busy() && (active.lease.markdownInsert?.apply(target.token, target.value, markdown) ?? false);
}
export function editorBusy(documentId: string) { return pendingInputs.has(documentId) ? 'operation' : active?.documentId === documentId ? active.lease.busy() : null; }
export function captureEditorLink(documentId: string, descriptor: LinkDescriptor): EditorLinkTarget | null {
  if (active?.documentId !== documentId || editorBusy(documentId)) return null;
  const link = active.lease.link?.capture(descriptor);
  return link ? { documentId, kind: active.kind, session: active.session, value: active.lease.snapshot().value, ...link } : null;
}
export function applyEditorLink(target: EditorLinkTarget, href: string): boolean {
  return active?.documentId === target.documentId && active.session === target.session && !editorBusy(target.documentId) && active.lease.snapshot().value === target.value && (active.lease.link?.apply(target.token, target.value, href) ?? false);
}
/** Until history resource contexts are enumerated, a cross-root migration must not guess. */
export function hasEditorRetainers(documentId: string) {
  return cache.has(documentId) || seeds.has(documentId) || pendingInputs.has(documentId) || active?.documentId === documentId || [...pending.values()].some(item => item.ticket.documentId === documentId);
}
export function captureSourcePatchTarget(documentId: string): SourcePatchTarget | null {
  if (active?.documentId !== documentId || active.kind !== 'source' || !active.lease.sourcePatches) return null;
  return { documentId, session: active.session, ...active.lease.sourcePatches.capture() };
}
export function applySourcePatches(target: SourcePatchTarget, patches: readonly SourceTextPatch[]) {
  if (active?.documentId !== target.documentId || active.session !== target.session || editorBusy(target.documentId)) return false;
  return active.lease.sourcePatches?.apply(target.revision, target.value, patches) ?? false;
}
export function applyAiEditorParagraph(id: string, expected: string, from: number, to: number, replacement: string, reviewDraft = false) {
  if (!active || active.documentId !== id || editorBusy(id)) return false;
  if (active.kind === 'visual' && reviewDraft)
    return from === 0 && to === expected.length && (active.lease.applyAiReviewDraft?.(expected, replacement) ?? false);
  if (active.kind === 'visual') return active.lease.applyAiParagraph?.(expected,from,to,replacement) ?? false;
  const target = captureSourcePatchTarget(id);
  return !!target && target.value === expected && applySourcePatches(target,[{from,to,before:expected.slice(from,to),text:replacement}]);
}
export function revealSourcePatch(target: SourcePatchTarget, from: number, to?: number) {
  const current = captureSourcePatchTarget(target.documentId);
  if (!current || current.session !== target.session || current.revision !== target.revision || editorBusy(target.documentId)) return false;
  active?.lease.sourcePatches?.reveal(from, to);
  return true;
}
/** Disk replacement starts a new history baseline; it must never become an undoable edit. */
export function refreshEditorDocument(documentId: string, value: string) {
  if (editorBusy(documentId)) return false;
  cache.delete(documentId); seeds.delete(documentId);
  if (active?.documentId === documentId) {
    if (!active.lease.refresh) return false;
    active.lease.refresh(value);
  }
  notifyEditorCommands();
  return true;
}

export function captureEditorSnapshot(kind: EditorKind, documentId: string): EditorSnapshot | null {
  if (active?.kind !== kind || active.documentId !== documentId) return null;
  return active.lease.snapshot();
}

export async function settleEditorInput(kind: EditorKind, documentId: string): Promise<EditorSnapshot> {
  const deadline = Date.now() + 3000;
  while (true) {
    if (active?.kind !== kind || active.documentId !== documentId)
      throw new Error('编辑器会话已改变，请重试。');
    const busy = active.lease.busy();
    if (busy === 'dialog') throw new Error('请先完成或取消当前插入窗口。');
    if (!busy) {
      // A compositionend may precede the final editor transaction.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (active?.kind !== kind || active.documentId !== documentId)
        throw new Error('编辑器会话已改变，请重试。');
      if (!active.lease.busy()) return active.lease.snapshot();
    }
    if (Date.now() >= deadline) throw new Error('输入尚未提交，请完成当前输入后重试。');
    await new Promise<void>(resolve => setTimeout(resolve, 16));
  }
}

/** Flush the currently mounted editor before a native window-close request. */
export async function settleActiveEditorInput() {
  await settleBodyInput();
  const session = active;
  if (!session) return null;
  return { documentId: session.documentId, snapshot: await settleEditorInput(session.kind, session.documentId) };
}

export function pendingSwitchSelection(kind: EditorKind, documentId: string, value: string) {
  // A StrictMode remount needs the same handoff until readiness settles.
  for (const { ticket } of pending.values())
    if (ticket.to === kind && ticket.documentId === documentId && ticket.value === value)
      return ticket.selection;
}

export function createEditorSwitchTicket(documentId: string, to: EditorKind, value: string, selection?: SwitchSelection): EditorSwitchTicket {
  const ticket = { id: ++nextTicket, documentId, to, value, selection } as const;
  let resolve!: (ready: boolean) => void;
  const promise = new Promise<boolean>(complete => { resolve = complete; });
  pending.set(ticket.id, { ticket, resolve, promise, ready: false });
  return ticket;
}

function settle(item: NonNullable<ReturnType<typeof pending.get>>, ready: boolean) {
  if (item.timeout) clearTimeout(item.timeout);
  if (item.readyTimer) clearTimeout(item.readyTimer);
  pending.delete(item.ticket.id);
  completed.set(item.ticket.id, ready);
  while (completed.size > 16) completed.delete(completed.keys().next().value!);
  item.resolve(ready);
}

export function markEditorReady(kind: EditorKind, documentId: string, value: string) {
  if (seeds.get(documentId)?.kind === kind) seeds.delete(documentId);
  for (const item of pending.values())
    if (item.ticket.to === kind && item.ticket.documentId === documentId && item.ticket.value === value) {
      item.ready = true;
      // The matching draft has mounted. The extra turn for mount effects
      // must not race the load timeout. Explicit failure can still cancel it.
      if (item.timeout) clearTimeout(item.timeout);
      item.readyTimer ??= setTimeout(() => {
        if (pending.has(item.ticket.id)) settle(item, true);
      }, 32);
    }
}

export function failEditorSwitch(kind: EditorKind, documentId: string) {
  for (const item of pending.values())
    if (item.ticket.to === kind && item.ticket.documentId === documentId)
      settle(item, false);
}

export function waitForEditorSwitch(ticket: EditorSwitchTicket): Promise<boolean> {
  const item = pending.get(ticket.id);
  if (!item) {
    const ready = completed.get(ticket.id) ?? false;
    completed.delete(ticket.id);
    return Promise.resolve(ready);
  }
  if (!item.ready && !item.timeout)
    item.timeout = setTimeout(() => settle(item, false), 3000);
  return item.promise;
}

export function cancelEditorSwitch(ticket: EditorSwitchTicket) {
  const item = pending.get(ticket.id);
  if (item) settle(item, false);
  completed.delete(ticket.id);
}
