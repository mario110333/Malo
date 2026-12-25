import { createRoot } from 'react-dom/client';
import { HtmlReader } from '../../components/html-reader';
import * as intake from '../../lib/html-intake';
import * as content from '../../lib/html-reader-content';
import '../../app/theme-colors.css';

/** Test-only visible reader, independent of the product shell and real library. */
export function mountHtmlIntakeHarness() {
  const root = createRoot(document.getElementById('root')!);
  window.htmlHarness = { intake, content, render: (session, position) => { root.render(<HtmlReader session={session} position={position} />); } };
}
