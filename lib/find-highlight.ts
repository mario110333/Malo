// The matched text may be a link or a syntax token with its own ink colour.
export function findHighlightRules(key: string) {
  const hit = CSS.escape(key);
  const current = CSS.escape(key + '-current');
  return `::highlight(${hit}){background:var(--find-hit);color:var(--selection-foreground)}
::highlight(${current}){background:var(--find-current);color:var(--selection-foreground);text-decoration:underline solid var(--warning) 1.5px}`;
}
