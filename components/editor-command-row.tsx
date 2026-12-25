import type { ReactNode } from 'react';
/** Search never changes this row's visibility, mounting or command target. */
export function EditorCommandRow({ hidden, onTarget, controls, className = '', targetLabel }: {
  hidden: boolean; onTarget: (element: HTMLDivElement | null) => void;
  controls: ReactNode; className?: string; targetLabel?: string; t?: (key: string) => string;
}) {
  return <div className="editor-command-container" hidden={hidden}>
    <div className={`editor-command-row ${className}`}>
      {targetLabel && <div className="editor-target-label" title={targetLabel}>{targetLabel}</div>}
      <div className="visual-tools-slot" ref={onTarget} />
      <div className="editing-view-tools">{controls}</div>
    </div>
  </div>;
}
