import {
  useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef,
  type Dispatch, type Ref, type SetStateAction,
} from 'react';
import { panePosition, sideForDocument, withPanePosition, type ComparisonState } from '@/lib/comparison';
import { comparisonEditor, editingSide } from '@/lib/comparison-editor';
import { editorBusy, retainEditorStates, type EditorKind } from '@/lib/editor-session';
import { otherSide, type LinkSide as Side } from '@/lib/reading-link';
import type { Position } from '@/lib/reader-storage';
import type { SpaceEditorPlace } from '@/lib/space-editor-place';
import { resolveViewTarget } from '@/lib/workspace-views';
import { useReadingLink } from './use-reading-link';

type ResumePane = (kind: EditorKind, place: SpaceEditorPlace) => Promise<boolean>;
export type PaneActions = {
  pending: boolean;
  editing: boolean;
  readingPosition: () => Position | undefined;
  resume: ResumePane;
  format: (name: string) => Promise<boolean>;
  sourceLine: () => number;
  edit: () => void;
  source: () => Promise<boolean>;
  finish: (receiving?: Promise<void>) => Promise<boolean>;
  bookmark: () => void;
  body: () => HTMLElement | null;
};

export type ComparisonActions = {
  readingPosition: (side: Side, id: string) => Position | undefined;
  sourceReadingLine: (side: Side, id: string) => number | undefined;
  allowChange: () => boolean;
  editingSide: () => Side | null;
  resume: (side: Side, ...args: Parameters<ResumePane>) => Promise<boolean>;
  sourceLine: () => number;
  bookmark: (side: Side, documentId: string) => void;
  edit: (documentId?: string) => void;
  source: (documentId?: string) => Promise<boolean>;
  exitEdit: () => Promise<boolean>;
  format: (documentId: string, name: string) => Promise<boolean>;
};

type Options = {
  state: ComparisonState;
  viewIds: Record<Side, string>;
  onChange: Dispatch<SetStateAction<ComparisonState>>;
  onVisit: (id: string) => void;
  onSourceSide?: (side: Side | null) => void;
  onSwap: () => void;
  onUndoReplacement: (side: Side) => void;
  onFeedback: (message: string) => void;
  t: (key: string) => string;
  onProgress: (id: string, position: Position) => void;
  onDocumentChange: (id: string, value: string) => void;
};

/** Focus belongs to the workspace. The live editor belongs to one view of a draft. */
export function useComparisonSession(
  ref: Ref<ComparisonActions>, options: Options, ready: boolean,
) {
  const { state, viewIds, onChange, onSourceSide } = options;
  const left = useRef<PaneActions>(null);
  const right = useRef<PaneActions>(null);
  const panes = { left, right };
  const [editor, dispatch] = useReducer(comparisonEditor, null);
  const owner = editingSide(editor, state, viewIds);
  if (editor && !owner) dispatch({ type: 'mode', target: editor, mode: 'read' });
  const sourceSide = editor?.mode === 'source' ? owner : null;
  const paused = !!editor?.paused;
  useLayoutEffect(() => { onSourceSide?.(sourceSide); }, [onSourceSide, sourceSide]);
  // Keep both visible drafts' history within the editor's existing cache.
  useEffect(() => retainEditorStates([state.left, state.right]), [state.left, state.right]);

  // Programmatic restoration and search must not pull the opposite pane.
  // Neither needs a render or a permanent change to the selected link mode.
  const restoring = useRef(false);
  const finding = useRef(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const pause = () => {
      finding.current = true;
      clearTimeout(timer);
      timer = setTimeout(() => { finding.current = false; }, 500);
    };
    document.addEventListener('workspace-find-navigation', pause);
    return () => { clearTimeout(timer); document.removeEventListener('workspace-find-navigation', pause); };
  }, []);
  const link = useReadingLink(left, right, ready ? state.left : undefined, ready ? state.right : undefined, state.sync, {
    focus: state.focus,
    canFollow: () => !restoring.current && !finding.current && !paused,
  });
  function resumeReading(side: Side) {
    restoring.current = false;
    if (paused && !sourceSide && owner === side) dispatch({ type: 'resume', viewId: viewIds[side] });
  }
  function navigate(side: Side, heading?: number) {
    resumeReading(side);
    link.navigate(side, heading);
  }
  function input() {
    if (editor && !paused) dispatch({ type: 'input' });
  }
  function undo(side: Side) {
    restoring.current = true;
    options.onUndoReplacement(side);
  }

  // A lazy editor owns its initiating side even before registering a session.
  function allowChange(swap = false) {
    if (!left.current?.pending && !right.current?.pending &&
        (!swap || (!editorBusy(state.left) && !editorBusy(state.right)))) return true;
    options.onFeedback(options.t('请先完成当前输入或插入操作。'));
    return false;
  }
  function exact(side: Side, id: string) {
    return resolveViewTarget(state, side, id) ? panes[side].current : null;
  }
  function command(id: string | undefined, fallback = state.focus) {
    const side = id === undefined ? fallback : sideForDocument(state, id);
    return side ? panes[side].current : null;
  }
  useImperativeHandle(ref, () => ({
    editingSide: () => owner,
    sourceReadingLine: (side, id) => sourceSide === side ? exact(side, id)?.sourceLine() : undefined,
    readingPosition: (side, id) => exact(side, id)?.readingPosition(),
    allowChange: () => allowChange(),
    sourceLine: () => panes[state.focus].current?.sourceLine() ?? 1,
    bookmark: (side, id) => exact(side, id)?.bookmark(),
    resume: async (side, kind, place) => panes[side].current?.resume(kind, place) ?? false,
    edit: id => command(id)?.edit(),
    source: async id => command(id, owner ?? state.focus)?.source() ?? false,
    format: async (id, name) => command(id)?.format(name) ?? false,
    exitEdit: async () => {
      if (!allowChange()) return false;
      return owner ? panes[owner].current?.finish() ?? false : true;
    },
  }));

  function pane(side: Side) {
    const id = state[side];
    const target = { viewId: viewIds[side], documentId: id };
    const active = state.focus === side;
    const editView: EditorKind | 'read' = owner === side && editor ? editor.mode : 'read';
    return {
      ref: panes[side], side, viewId: target.viewId, active, editView,
      peerEditing: owner === otherSide(side) && editor?.documentId === id,
      position: panePosition(state, side),
      onOutlineReady: link.onOutline,
      onNavigate: navigate,
      progressLinked: state.sync,
      onUndoReplacement: undo,
      onFocusPane() {
        if (active) return;
        options.onVisit(id);
        onChange(previous => previous[side] !== id || previous.focus === side ? previous : { ...previous, focus: side });
      },
      onPosition(position: Position) {
        if (active || state.left !== state.right) options.onProgress(id, position);
        onChange(previous => withPanePosition(previous, side, id, position));
        link.follow(side);
      },
      onDocumentChange(documentId: string, value: string) {
        input();
        options.onDocumentChange(documentId, value);
      },
      async onStartEdit(receiving?: Promise<void>) {
        // Module loading can outlive a focus change. Ask the currently mounted
        // peer to finish its own input, never the receiving pane's buffer.
        const peer = panes[otherSide(side)].current;
        return peer?.editing ? peer.finish(receiving) : true;
      },
      onEnterEdit: (mode: EditorKind) => dispatch({ type: 'enter', target, mode }),
      onEditMode(mode: EditorKind | 'read') {
        if (mode === 'read') restoring.current = true;
        dispatch({ type: 'mode', target, mode });
      },
    };
  }

  return {
    pane, link, paused, sourceOpen: sourceSide !== null, undo, input,
    swap: () => { if (allowChange(true)) options.onSwap(); },
    changeLink: (mode: 'off' | 'progress' | 'chapter') => {
      restoring.current = false;
      if (paused && !sourceSide) dispatch({ type: 'resume' });
      link.selectMode(mode);
      onChange(previous => previous.sync === (mode === 'progress') ? previous : { ...previous, sync: mode === 'progress' });
    },
    gesture(target: EventTarget, reading: boolean) {
      restoring.current = false;
      if (reading && paused && target instanceof Element) {
        const side = target.closest<HTMLElement>('.compare-pane')?.dataset.side;
        if (side === 'left' || side === 'right') resumeReading(side);
      }
      link.takeOver(target);
    },
  };
}
