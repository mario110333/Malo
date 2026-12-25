import { createRoot } from 'react-dom/client';
import { translate, type Locale } from '../../lib/i18n';
import { DocxReader } from '../../components/docx-reader';
import * as reading from '../../lib/docx-reading';
import * as content from '../../lib/html-reader-content';
import * as quick from '../../lib/docx-quick-preview';
import '../../app/theme-colors.css';

export type DocxReadingHarness = {
  reading: typeof reading; content: typeof content; quick: typeof quick; value?: reading.DocxReading;
  locale?: Locale;
  position?: reading.DocxReadingPosition; selected?: { from: number; to: number; quote: string } | null;
  sourceSelection?: readonly reading.DocxSourceAnchor[] | null; mismatches: number;
  render: (value: reading.DocxReading, position?: reading.DocxReadingPosition, reveal?: { from: number; to: number; requestId: string | number }) => void;
  unmount: () => void;
};
/** Test-only visible DOCX pane, independent of the product shell and real library. */
export function mountDocxReadingHarness(): DocxReadingHarness {
  const root = createRoot(document.getElementById('root')!);
  const harness: DocxReadingHarness = {
    reading, content, quick, mismatches: 0,
    render(value, position, reveal) {
      harness.value = value;
      root.render(<DocxReader t={harness.locale ? key => translate(harness.locale!, key) : undefined} reading={value} mode="reflow" position={position} reveal={reveal}
        onPosition={position => { harness.position = position; }}
        onSelection={value => { harness.selected = value; }}
        onSourceSelection={value => { harness.sourceSelection = value; }}
        onPositionMismatch={() => { harness.mismatches++; }} />);
    },
    unmount() { root.unmount(); },
  };
  return harness;
}
