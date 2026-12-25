import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { READING_DIVIDER_HIT_WIDTH, splitColumns } from '@/lib/workspace-geometry';
import { SplitDivider } from './workspace-controls';

export function DualDocumentColumns({
  ratio,
  onRatio,
  label,
  reading = false,
  reversed = false,
  children,
  className,
  ...events
}: Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  ratio: number;
  onRatio: (value: number) => void;
  label: string;
  reading?: boolean;
  reversed?: boolean;
  children: [ReactNode, ReactNode];
}) {
  // Only the everyday reading surface has a shared, zero-width center line.
  // Its panes inset their contents, leaving the separator above empty space.
  const { left, right } = reading ? splitColumns(100, ratio) : { left: ratio, right: 100 - ratio };
  const style: CSSProperties & { '--reading-divider-inset'?: string } = {
    gridTemplateColumns: `minmax(0, ${left}fr) ${reading ? 0 : 28}px minmax(0, ${right}fr)`,
  };
  if (reading) style['--reading-divider-inset'] = `${READING_DIVIDER_HIT_WIDTH / 2}px`;
  // Keep live editors and scroll containers in the DOM. Keyboard navigation
  // follows the physical grid; older hosts keep the natural DOM order.
  const keepOrder = reading && CSS.supports('reading-flow', 'grid-rows');
  const reverse = keepOrder && reversed;
  return (
    <div
      {...events}
      className={`comparison-columns${className ? ` ${className}` : ''}`}
      data-unbalanced={ratio < 45 || ratio > 55}
      data-reading-grid={keepOrder || undefined}
      style={style}
    >
      {children[reverse ? 1 : 0]}
      <SplitDivider
        appearance="documents"
        reading={reading}
        value={ratio}
        onChange={onRatio}
        label={label}
      />
      {children[reverse ? 0 : 1]}
    </div>
  );
}
