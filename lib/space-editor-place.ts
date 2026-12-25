import {
  captureEditingViewport,
  type EditingViewport,
} from './editing-viewport';
import { activeSourceView, type EditorKind } from './editor-session';
import type { SourceReturnPoint } from './source-viewport';

export type SpaceEditorPlace = {
  side?: 'left' | 'right';
  background?: boolean;
  viewport?: EditingViewport;
  scroll?: SourceReturnPoint;
};

// The pane with the live editor can differ from the active reading pane.
// Keep no DOM nodes or editor instances in a space visit.
export function captureSpaceEditor(kind: EditorKind): SpaceEditorPlace {
  const pane = document.querySelector<HTMLElement>(
    '.compare-pane[data-editing="true"]',
  );
  const side =
    pane?.dataset.side === 'left' ? 'left' : pane ? 'right' : undefined;
  if (kind === 'visual') {
    const view =
      pane?.querySelector<HTMLElement>('.compare-scroll') ??
      document.querySelector<HTMLElement>('.visual-scroll:not([hidden])');
    return {
      side,
      viewport: view ? captureEditingViewport(view, 0.5) : undefined,
    };
  }
  return { side, scroll: activeSourceView()?.capture() };
}
