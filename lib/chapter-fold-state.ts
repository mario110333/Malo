/** View state only: no document text, editor history or save status is stored here. */
export type ChapterBlock = { title?: string; level?: number; text: string; identity?: string };
export type Chapter = { index: number; end: number; level: number; title: string; key: string; persist: boolean; hasBody: boolean };
const STORAGE = 'malo.chapter-folds.v1', MAX_SCOPES = 24, MAX_KEYS = 64;
const states = new Map<string, Set<string>>(), listeners = new Map<string, Set<() => void>>();
const revealed = new Map<string, Set<string>>(), focus = new Map<string, { key: string; folds: Set<string> }>();
let loaded = false;
export const chapterScope = (documentId: string, context: string) => `${context}:${documentId}`;
export function chaptersFromBlocks(blocks: ChapterBlock[]): Chapter[] {
  const chapters: Chapter[] = [], parents: Chapter[] = [];
  const nonempty = [0]; for (const block of blocks) nonempty.push(nonempty.at(-1)! + (block.text.trim() || block.level ? 1 : 0));
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]; if (!block.level || block.title === undefined) continue;
    while (parents.length && parents.at(-1)!.level >= block.level) parents.pop()!.end = index;
    const ancestry = JSON.stringify(parents.map(parent => parent.title.slice(0, 96)));
    const chapter = { index, end: blocks.length, level: block.level, title: block.title, key: ancestry, persist: block.title.length <= 256 && parents.every(parent => parent.title.length <= 96), hasBody: false };
    chapters.push(chapter); parents.push(chapter);
  }
  for (const chapter of chapters) {
    const blockId = blocks[chapter.index].identity;
    const identity = blockId ? JSON.stringify(['structured-block', blockId]) : JSON.stringify([chapter.level, chapter.title.slice(0, 256), chapter.key, blocks[chapter.index + 1]?.text.slice(0, 96) ?? '', chapter.end > chapter.index + 1 ? blocks[chapter.end - 1]?.text.slice(-96) : '']);
    chapter.key = identity; chapter.persist = (blockId ? blockId.length <= 200 : chapter.persist) && identity.length <= 1200;
    chapter.hasBody = nonempty[chapter.end] > nonempty[chapter.index + 1];
  }
  const counts = new Map<string, number>(); for (const chapter of chapters) counts.set(chapter.key, (counts.get(chapter.key) ?? 0) + 1);
  for (const chapter of chapters) if (counts.get(chapter.key)! > 1 || !chapter.persist) { chapter.persist = false; chapter.key = `volatile:${chapter.index}:${chapter.key}`; }
  return chapters;
}
function load() {
  if (loaded || typeof localStorage === 'undefined') return; loaded = true;
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '[]');
    if (Array.isArray(entries)) for (const entry of entries.slice(-MAX_SCOPES)) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].length <= 300 && Array.isArray(entry[1]))
        states.set(entry[0], new Set(entry[1].filter((key: unknown): key is string => typeof key === 'string' && key.length <= 1200 && !key.startsWith('volatile:')).slice(0, MAX_KEYS)));
    }
  } catch { /* Invalid/unavailable view preferences expand safely. */ }
}
export function chapterFolds(scope: string) { load(); const base = focus.get(scope)?.folds ?? states.get(scope) ?? new Set<string>(); const temporary = revealed.get(scope); return temporary?.size ? new Set([...base].filter(key => !temporary.has(key))) : base; }
export function focusedChapter(scope: string) { return focus.get(scope)?.key; }
function notify(scope: string) { for (const listener of listeners.get(scope) ?? []) listener(); }
export function reconcileChapterFolds(scope: string, chapters: Chapter[], changed = false) {
  const valid = new Set(chapters.filter(chapter => chapter.hasBody && (!changed || chapter.persist)).map(chapter => chapter.key));
  load(); states.set(scope, new Set([...(states.get(scope) ?? [])].filter(key => valid.has(key))));
  while (states.size > MAX_SCOPES) { const oldest = [...states.keys()].find(key => key !== scope && !listeners.has(key)) ?? states.keys().next().value!; states.delete(oldest); focus.delete(oldest); revealed.delete(oldest); }
  const activeFocus = focus.get(scope); if (activeFocus) { const target = chapters.find(chapter => chapter.key === activeFocus.key); if (!target) focus.delete(scope); else activeFocus.folds = new Set(chapters.filter(item => item.hasBody && !(item.index >= target.index && item.index < target.end) && !(item.index < target.index && target.index < item.end)).map(item => item.key)); }
  const temporary = revealed.get(scope); if (temporary) revealed.set(scope, new Set([...temporary].filter(key => valid.has(key))));
  return chapterFolds(scope);
}
export function setChapterFolds(scope: string, next: Set<string>) {
  focus.delete(scope); revealed.delete(scope);
  load(); states.delete(scope); states.set(scope, new Set(next));
  while (states.size > MAX_SCOPES) { const oldest = states.keys().next().value!; states.delete(oldest); focus.delete(oldest); revealed.delete(oldest); }
  try { localStorage.setItem(STORAGE, JSON.stringify([...states].map(([id, keys]) => [id, [...keys].filter(key => !key.startsWith('volatile:')).slice(0, MAX_KEYS)]))); } catch { /* Folding still works for this session. */ }
  notify(scope);
}
export function subscribeChapterFolds(scope: string, listener: () => void) {
  const group = listeners.get(scope) ?? new Set<() => void>(); group.add(listener); listeners.set(scope, group);
  return () => { group.delete(listener); if (!group.size) { listeners.delete(scope); const active = focus.get(scope); if (active) active.folds = new Set([...active.folds].slice(0, MAX_KEYS)); const temporary = revealed.get(scope); if (temporary) revealed.set(scope, new Set([...temporary].slice(0, MAX_KEYS))); const saved = states.get(scope); if (saved) states.set(scope, new Set([...saved].slice(0, MAX_KEYS))); } };
}
/** A navigation target opens exactly its enclosing chapters, retaining other nested state. */
export function revealChapterBlock(scope: string, chapters: Chapter[], index: number) {
  const next = new Set(revealed.get(scope)); let changed = false;
  const base = focus.get(scope)?.folds ?? states.get(scope) ?? new Set<string>();
  for (const chapter of chapters) if (chapter.index < index && index < chapter.end && base.has(chapter.key) && !next.has(chapter.key)) { next.add(chapter.key); changed = true; }
  if (changed) { revealed.set(scope, next); notify(scope); }
}
export function revealChapterKeys(scope: string, keys: Iterable<string>) {
  const next = new Set(revealed.get(scope)); for (const key of keys) next.add(key);
  revealed.set(scope, next); notify(scope);
}
export function focusChapter(scope: string, chapters: Chapter[], chapter: Chapter, protectedKeys: Set<string> = new Set()) {
  const folds = new Set(chapters.filter(item => item.hasBody && !protectedKeys.has(item.key) && !(item.index >= chapter.index && item.index < chapter.end) && !(item.index < chapter.index && chapter.index < item.end)).map(item => item.key));
  focus.set(scope, { key: chapter.key, folds }); revealed.delete(scope); notify(scope);
}
export function restoreChapterFocus(scope: string) { if (focus.delete(scope)) { revealed.delete(scope); notify(scope); } }
/** Keep only the current target visible; other automatically revealed ancestors return. */
export function restoreChapterReveals(scope: string, chapters: Chapter[], index: number) {
  if (!revealed.has(scope)) return;
  revealed.set(scope, new Set([...revealed.get(scope)!].filter(key => chapters.some(chapter => chapter.key === key && chapter.index < index && index < chapter.end)))); notify(scope);
}
export type ChapterAction = 'collapse-all' | 'expand-all' | 'focus-current' | 'restore-focus' | 'copy-current' | 'export-current' | 'restore-navigation';
export type ChapterCommand = {
  scope: string;
  action: ChapterAction;
  target?: { ordinal:number; title:string; level:number };
};
export function chosenChapter(chapters: Chapter[], index: number, target?: ChapterCommand['target']) {
  if (!target) return chapters.findLast(item => item.index <= index && index < item.end);
  const item = chapters[target.ordinal];
  return item && item.level === target.level && item.title === target.title ? item : undefined;
}

export function requestChapterCommand(scope: string, action: ChapterAction, target?: ChapterCommand['target']) {
  window.dispatchEvent(new CustomEvent<ChapterCommand>('malo-chapter-command', { detail: { scope, action, target } }));
}
export function requestChapterDelivery(scope: string, documentId: string, chapters: Chapter[], chapter: Chapter, action: 'copy-current' | 'export-current', identity?: { sourceLine: number; sourceValue?: string }) {
  window.dispatchEvent(new CustomEvent('malo-chapter-delivery', { detail: { scope, documentId, ordinal: chapters.indexOf(chapter), title: chapter.title, level: chapter.level, action, ...identity } }));
}

/** All navigation adapters reveal before measuring; fold tools are excluded from text indexes. */
export function revealFoldedElement(target: Node) {
  const element = target instanceof Element ? target : target.parentElement;
  element?.closest('.markdown-body,.ProseMirror')?.dispatchEvent(new CustomEvent('malo-chapter-reveal', { detail: { target: element }, bubbles: true }));
}

/** With folded text, report position in complete block order rather than compressed height. */
export function chapterReadingPercent(view: HTMLElement, ordinary: number) {
  const root = view.querySelector<HTMLElement>('.ProseMirror,article.markdown-body');
  if (!root?.querySelector('[data-chapter-hidden="true"]')) return ordinary;
  const blocks = [...root.children].flatMap(child => child.classList.contains('reading-chunk') ? [...child.children] : [child]);
  const top = view.getBoundingClientRect().top + 28;
  let current = 0;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index] as HTMLElement;
    if (block.dataset.chapterHidden === 'true') continue;
    if (block.getBoundingClientRect().top > top) break;
    current = index;
  }
  return Math.min(99, Math.round(current / Math.max(1, blocks.length) * 100));
}
