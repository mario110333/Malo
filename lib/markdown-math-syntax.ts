import type MarkdownIt from 'markdown-it';

export function installMathSyntax(md: InstanceType<typeof MarkdownIt>) {
  // Parse math before Markdown can consume underscores, backslashes or matrix rows.
  md.inline.ruler.before('escape', 'math', (state, silent) => {
    const start = state.pos;
    const opener = state.src.startsWith('\\(', start)
      ? '\\('
      : state.src.startsWith('\\[', start)
        ? '\\['
      : state.src.startsWith('$$', start)
        ? '$$'
        : state.src[start] === '$'
          ? '$'
          : '';
    if (!opener) return false;
    // Escaped square brackets are literal in link labels. Respect this during
    // the silent label scan too, or two different links can be swallowed.
    if (opener === '\\[' && (silent || state.linkLevel > 0)) return false;
    const closer = opener === '\\(' ? '\\)' : opener === '\\[' ? '\\]' : opener;
    if (opener === '$' && /\s/.test(state.src[start + 1] ?? ' ')) return false;
    let end = state.src.indexOf(closer, start + opener.length);
    while (end >= 0 && state.src[end - 1] === '\\')
      end = state.src.indexOf(closer, end + closer.length);
    if (
      end < 0 ||
      end + closer.length > state.posMax ||
      (opener === '$' && /\s/.test(state.src[end - 1]))
    )
      return false;
    if (!silent) {
      const token = state.push('math_inline', '', 0);
      token.content = state.src.slice(start + opener.length, end);
      token.markup = opener;
    }
    state.pos = end + closer.length;
    return true;
  });
  md.block.ruler.before(
    'fence',
    'math_block',
    (state, start, end, silent) => {
      const first = state.src.slice(
        state.bMarks[start] + state.tShift[start],
        state.eMarks[start],
      );
      const opener = first.startsWith('$$')
        ? '$$'
        : first.startsWith('\\[')
          ? '\\['
          : '';
      if (!opener) return false;
      const closer = opener === '$$' ? '$$' : '\\]';
      let content = first.slice(opener.length);
      let next = start + 1;
      while (!content.includes(closer) && next < end) {
        content +=
          '\n' +
          state.src.slice(
            state.bMarks[next] + state.tShift[next],
            state.eMarks[next],
          );
        next++;
      }
      const close = content.indexOf(closer);
      if (close < 0 || content.slice(close + closer.length).trim())
        return false;
      if (silent) return true;
      const token = state.push('math_block', 'div', 0);
      token.content = content.slice(0, close).trim();
      token.map = [start, next];
      token.block = true;
      state.line = next;
      return true;
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  );
}
