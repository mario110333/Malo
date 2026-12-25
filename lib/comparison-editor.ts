import type { ComparisonState } from './comparison';
import type { EditorKind } from './editor-session';
import type { LinkSide } from './reading-link';

type Target = { viewId: string; documentId: string };
type Editor = (Target & { mode: EditorKind; paused: boolean }) | null;
type Action =
  | { type: 'enter'; target: Target; mode: EditorKind }
  | { type: 'mode'; target: Target; mode: EditorKind | 'read' }
  | { type: 'input' }
  | { type: 'resume'; viewId?: string };

// The same draft can be visible twice. Only the original view may host its
// editor, even when focus moves, the columns swap or a pane is replaced.
export function editingSide(editor: Editor, state: ComparisonState, views: Record<LinkSide, string>) {
  if (!editor) return null;
  if (views.left === editor.viewId && state.left === editor.documentId) return 'left';
  if (views.right === editor.viewId && state.right === editor.documentId) return 'right';
  return null;
}

export function comparisonEditor(current: Editor, action: Action): Editor {
  if (action.type === 'input') {
    return current && !current.paused ? { ...current, paused: true } : current;
  }
  if (action.type === 'resume') {
    // A deliberate mode selection has no originating pane. It can resume a
    // visual editor, but source and preview never drive the opposite pane.
    if (!current?.paused || current.mode === 'source' ||
        (action.viewId !== undefined && action.viewId !== current.viewId)) return current;
    return { ...current, paused: false };
  }
  const { target, mode } = action;
  // An acquired editor may mount synchronously before the departing editor's
  // queued exit commits. A switch or rollback belongs to its own view only.
  if (action.type !== 'enter' && (
    current?.viewId !== target.viewId || current.documentId !== target.documentId
  )) return current;
  return mode === 'read' ? null : { ...target, mode, paused: true };
}
