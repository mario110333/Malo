import { isCompositionKey } from './keyboard-composition';
import type { Node as ProseNode } from 'prosemirror-model';
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Selection,
} from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import {
  chapterFolds,
  chaptersFromBlocks,
  reconcileChapterFolds,
  revealChapterBlock,
  revealChapterKeys,
  focusChapter,
  restoreChapterFocus,
  restoreChapterReveals,
  requestChapterDelivery, chosenChapter, type ChapterCommand,
  setChapterFolds,
  subscribeChapterFolds,
  type Chapter,
  type ChapterBlock,
} from './chapter-fold-state';

type Block = { from: number; to: number };
type Chapters = { blocks: Block[]; chapters: Chapter[] };
type FoldState = Chapters & { folds: Set<string>; decorations: DecorationSet };
type Options = {
  documentId?: string;
  chapterIdentity?: (state: EditorView['state'], index: number) => { sourceLine: number; sourceValue: string };
  blockIdentity?: (node: ProseNode) => string | undefined;
  onChapterDelivery?: (state: EditorView['state'], chapter: Chapter, action: 'copy-current' | 'export-current') => void;
  isComposing: () => boolean;
  onFeedback: (message: string, origin?: Element) => void;
  t: (key: string) => string;
};
export const visualChapterFoldKey = new PluginKey<FoldState>(
  'visual-chapter-folds',
);

/** Only real top-level headings define sections; nested containers stay intact. */
function documentChapters(doc: ProseNode, identity?: Options['blockIdentity']): Chapters {
  const blocks: Block[] = [],
    content: ChapterBlock[] = [];
  doc.forEach((node, from) => {
    blocks.push({ from, to: from + node.nodeSize });
    const text =
      node.type.name === 'preserved_block'
        ? String(node.attrs.source ?? '')
        : node.textContent || (node.type.name === 'paragraph' ? '' : '\uFFFC');
    content.push(
      node.type.name === 'heading'
        ? { text, title: node.textContent, level: Number(node.attrs.level), identity: identity?.(node) }
        : { text },
    );
  });
  return { blocks, chapters: chaptersFromBlocks(content) };
}

function sameFolds(left: Set<string>, right: Set<string>) {
  return (
    left === right ||
    (left.size === right.size && [...left].every((key) => right.has(key)))
  );
}

function validFolds(folds: Set<string>, chapters: Chapter[], changed = false) {
  if (!folds.size) return folds;
  return new Set(
    chapters
      .filter(
        (chapter) =>
          chapter.hasBody &&
          (!changed || chapter.persist) &&
          folds.has(chapter.key),
      )
      .map((chapter) => chapter.key),
  );
}

function containsSelection(
  chapter: Chapter,
  model: Chapters,
  selection: Selection,
) {
  const from = model.blocks[chapter.index + 1]?.from;
  const to = model.blocks[chapter.end]?.from ?? model.blocks.at(-1)?.to;
  if (from === undefined || to === undefined || from >= to) return false;
  return selection.ranges.some((range) =>
    range.$from.pos === range.$to.pos
      ? range.$from.pos >= from && range.$from.pos < to
      : range.$from.pos < to && range.$to.pos > from,
  );
}

function revealSelection(
  folds: Set<string>,
  model: Chapters,
  selection: Selection,
) {
  if (!folds.size) return folds;
  const next = new Set(folds);
  for (const chapter of model.chapters)
    if (next.has(chapter.key) && containsSelection(chapter, model, selection))
      next.delete(chapter.key);
  return next;
}

function chapterButton(
  view: EditorView,
  scope: string,
  chapter: Chapter,
  folded: boolean,
  options: Options,
) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chapter-fold-toggle';
  button.contentEditable = 'false';
  button.dataset.readerTool = '章节折叠';
  button.dataset.chapterFold = chapter.key;
  button.setAttribute('aria-expanded', String(!folded));
  const label = `${options.t(folded ? '展开章节' : '收起章节')} · ${chapter.title || options.t('未命名标题')}`;
  button.title = label;
  button.setAttribute('aria-label', label);
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.6');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'm9 6 6 6-6 6');
  icon.append(path);
  button.append(icon);
  button.onmousedown = (event) => event.preventDefault();
  button.onclick = () => {
    const model = visualChapterFoldKey.getState(view.state);
    const liveChapter = model?.chapters.find(
      (item) => item.key === chapter.key,
    );
    if (!model || !liveChapter || view.isDestroyed) return;
    const next = new Set(model.folds),
      collapsing = !next.has(chapter.key);
    const reason =
      collapsing && (view.composing || options.isComposing())
        ? options.t('输入法正在输入，请完成输入后再收起章节。')
        : collapsing && !view.state.selection.empty &&
            containsSelection(liveChapter, model, view.state.selection)
          ? options.t('选区包含本章正文，请先收起选区。')
          : '';
    if (reason) {
      options.onFeedback(reason,button);
      return;
    }
    const heading = view.nodeDOM(model.blocks[liveChapter.index].from);
    const scroll = view.dom.closest<HTMLElement>(
      '.reader-scroll,.compare-scroll',
    );
    const top =
      heading instanceof HTMLElement && scroll
        ? heading.getBoundingClientRect().top
        : null;
    const restoreFocus = document.activeElement === button;
    if (collapsing && containsSelection(liveChapter, model, view.state.selection)) {
      // A caret left by a dismissed selection must stay in visible, editable text.
      const headingEnd = model.blocks[liveChapter.index].to - 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, headingEnd)).setMeta('addToHistory', false));
    }
    if (collapsing) next.add(chapter.key);
    else next.delete(chapter.key);
    setChapterFolds(scope, next);
    // Measure only the clicked heading, after synchronous decoration dispatch.
    const updatedHeading = view.nodeDOM(model.blocks[liveChapter.index].from);
    if (top !== null && scroll && updatedHeading instanceof HTMLElement)
      scroll.scrollTop += updatedHeading.getBoundingClientRect().top - top;
    if (restoreFocus && updatedHeading instanceof HTMLElement)
      updatedHeading
        .querySelector<HTMLButtonElement>('[data-chapter-fold]')
        ?.focus({ preventScroll: true });
  };
  return button;
}

function decorate(
  doc: ProseNode,
  model: Chapters,
  folds: Set<string>,
  scope: string,
  options: Options,
) {
  const decorations: Decoration[] = [],
    hidden = new Int32Array(model.blocks.length + 1);
  for (const chapter of model.chapters) {
    if (!chapter.hasBody) continue;
    const folded = folds.has(chapter.key),
      block = model.blocks[chapter.index];
    if (folded) {
      hidden[chapter.index + 1]++;
      hidden[chapter.end]--;
    }
    decorations.push(
      Decoration.node(block.from, block.to, {
        'data-chapter-heading': 'true',
        'aria-label': chapter.title,
        'data-chapter-collapsed': String(folded),
      }),
    );
    decorations.push(
      Decoration.widget(
        block.from + 1,
        (view) => chapterButton(view, scope, chapter, folded, options),
        {
          key: `${chapter.key}:${chapter.index}:${folded}`,
          side: -1,
          stopEvent: () => true,
          ignoreSelection: true,
        },
      ),
    );
    if (folded)
      decorations.push(
        Decoration.widget(
          block.to - 1,
          () => {
            const hint = document.createElement('span');
            hint.className = 'chapter-fold-label';
            hint.contentEditable = 'false';
            hint.dataset.readerTool = '章节折叠提示';
            hint.textContent = options.t('正文已折叠');
            return hint;
          },
          {
            key: `${chapter.key}:${chapter.index}:label`,
            side: 1,
            stopEvent: () => true,
            ignoreSelection: true,
          },
        ),
      );
  }
  let depth = 0;
  for (let index = 0; index < model.blocks.length; index++) {
    depth += hidden[index];
    if (depth > 0)
      decorations.push(
        Decoration.node(model.blocks[index].from, model.blocks[index].to, {
          'data-chapter-hidden': 'true',
        }),
      );
  }
  return DecorationSet.create(doc, decorations);
}

/** Remove the old view-specific plugin before reusing the persistent editor session. */
export function removeVisualChapterFolds(state: EditorState) {
  const previous = visualChapterFoldKey.get(state);
  return previous
    ? state.reconfigure({
        plugins: state.plugins.filter((plugin) => plugin !== previous),
      })
    : state;
}

/** A reset keeps the existing model cache, but drops ambiguous session-only identities. */
export function resetVisualChapterFolds(state: EditorState) {
  return state.apply(
    state.tr
      .setMeta(visualChapterFoldKey, 'document-reset')
      .setMeta('addToHistory', false),
  );
}

export function visualChapterFolds(scope: string, options: Options) {
  return new Plugin<FoldState>({
    key: visualChapterFoldKey,
    state: {
      init(_, state) {
        const model = documentChapters(state.doc, options.blockIdentity);
        const folds = revealSelection(
          reconcileChapterFolds(scope, model.chapters),
          model,
          state.selection,
        );
        return {
          ...model,
          folds,
          decorations: decorate(state.doc, model, folds, scope, options),
        };
      },
      apply(transaction, current, _old, state) {
        const meta = transaction.getMeta(visualChapterFoldKey);
        if (
          !transaction.docChanged &&
          !meta &&
          (!transaction.selectionSet || !current.folds.size)
        )
          return current;
        const model = transaction.docChanged
          ? documentChapters(state.doc, options.blockIdentity)
          : current;
        const changed = transaction.docChanged || meta === 'document-reset';
        const candidate = meta === 'sync' ? chapterFolds(scope) : current.folds;
        const folds = revealSelection(
          validFolds(candidate, model.chapters, changed),
          model,
          state.selection,
        );
        if (!transaction.docChanged && sameFolds(folds, current.folds))
          return current;
        return {
          ...model,
          folds,
          decorations: decorate(state.doc, model, folds, scope, options),
        };
      },
    },
    props: {
      decorations: (state) => visualChapterFoldKey.getState(state)?.decorations,
      handleKeyDown(view, event) {
        if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) || view.composing ||
          options.isComposing() || view.state.selection.empty) return false;
        const caret = TextSelection.near(view.state.doc.resolve(view.state.selection.to));
        view.dispatch(view.state.tr.setSelection(caret).setMeta('addToHistory', false));
        return true;
      },
    },
    view(editor) {
      let publishing = false;
      let lastNavigation = -1;
      const publish = (state: FoldState, changed = false) => {
        const before = chapterFolds(scope);
        if (changed) reconcileChapterFolds(scope, state.chapters, true);
        if (!sameFolds(before, state.folds)) {
          publishing = true;
          try {
            revealChapterKeys(scope, [...before].filter(key => !state.folds.has(key)));
          } finally {
            publishing = false;
          }
        }
      };
      publish(visualChapterFoldKey.getState(editor.state)!);
      const unsubscribe = subscribeChapterFolds(scope, () => {
        if (!publishing && !editor.isDestroyed)
          editor.dispatch(
            editor.state.tr
              .setMeta(visualChapterFoldKey, 'sync')
              .setMeta('addToHistory', false),
          );
      });
      const command = (event: Event) => {
        const detail = (event as CustomEvent<ChapterCommand>)
          .detail;
        if (detail?.scope !== scope || editor.isDestroyed) return;
        const model = visualChapterFoldKey.getState(editor.state)!;
        const index = model.blocks.findIndex(block => editor.state.selection.from >= block.from && editor.state.selection.from < block.to);
        const chapter = chosenChapter(model.chapters,index,detail.target);
        if (detail.target && !chapter) {
          options.onFeedback(options.t('章节范围已变化，请重新选择章节导出。'));
          return;
        }
        if (detail.action === 'restore-focus') { restoreChapterFocus(scope); return; }
        if (detail.action === 'restore-navigation') { restoreChapterReveals(scope, model.chapters, index); return; }
        if ((detail.action === 'copy-current' || detail.action === 'export-current') && chapter) {
          if (options.onChapterDelivery) options.onChapterDelivery(editor.state, chapter, detail.action);
          else if (options.chapterIdentity) requestChapterDelivery(scope, options.documentId ?? scope.replace(/^(?:single:body|compare:(?:left|right):body):/, ''), model.chapters, chapter, detail.action, options.chapterIdentity(editor.state, chapter.index));
          return;
        }
        if (detail.action === 'focus-current' && chapter) {
          if (editor.composing || options.isComposing()) { options.onFeedback(options.t('输入法正在输入，请完成输入后再收起章节。')); return; }
          focusChapter(scope, model.chapters, chapter, new Set(model.chapters.filter(item => containsSelection(item, model, editor.state.selection)).map(item => item.key))); return;
        }
        if (detail.action === 'expand-all') {
          setChapterFolds(scope, new Set());
          return;
        }
        if (detail.action !== 'collapse-all') return;
        if (editor.composing || options.isComposing()) {
          options.onFeedback(
            options.t('输入法正在输入，请完成输入后再收起章节。'),
          );
          return;
        }
        const next = new Set(model.folds);
        let deferred = false;
        for (const chapter of model.chapters) {
          if (!chapter.hasBody) continue;
          if (containsSelection(chapter, model, editor.state.selection))
            deferred = true;
          else next.add(chapter.key);
        }
        setChapterFolds(scope, next);
        if (deferred)
          options.onFeedback(options.t('已暂缓收起包含当前光标或选区的章节。'));
      };
      const reveal = (event: Event) => {
        const target = (event as CustomEvent<{ target: Element }>).detail
          ?.target;
        if (
          !(target instanceof Element) ||
          !editor.dom.contains(target) ||
          editor.isDestroyed
        )
          return;
        const model = visualChapterFoldKey.getState(editor.state)!;
        let position: number;
        try {
          position = editor.posAtDOM(target, 0);
        } catch {
          return;
        }
        const index = model.blocks.findIndex(
          (block) => position >= block.from && position < block.to,
        );
        if (index >= 0) { lastNavigation = index; revealChapterBlock(scope, model.chapters, index); }
      };
      const revealRoot = editor.dom.closest('.markdown-body') ?? editor.dom;
      window.addEventListener('malo-chapter-command', command);
      const finishNavigation = () => { const model = visualChapterFoldKey.getState(editor.state); if (model && lastNavigation >= 0) restoreChapterReveals(scope, model.chapters, lastNavigation); };
      window.addEventListener('malo-chapter-navigation-end', finishNavigation);
      revealRoot.addEventListener('malo-chapter-reveal', reveal);
      return {
        update(view, previous) {
          const state = visualChapterFoldKey.getState(view.state)!;
          if (state !== visualChapterFoldKey.getState(previous))
            publish(state, previous.doc !== view.state.doc);
        },
        destroy() {
          unsubscribe();
          window.removeEventListener('malo-chapter-command', command);
          window.removeEventListener('malo-chapter-navigation-end', finishNavigation);
          revealRoot.removeEventListener('malo-chapter-reveal', reveal);
        },
      };
    },
  });
}
