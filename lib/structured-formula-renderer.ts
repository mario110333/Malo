import katex from 'katex';

// Keep the strict proofreading renderer behind one lazy, named entry. An
// invalid formula must leave the source intact, never pass as a preview.
export function renderStructuredFormula(source: string, displayMode: boolean) {
  return katex.renderToString(source, {
    displayMode,
    throwOnError: true,
    trust: false,
    strict: 'error',
    maxExpand: 1000,
  });
}
