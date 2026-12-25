import type MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import hljs from 'highlight.js/lib/common';

export function markdownExtensions(md: InstanceType<typeof MarkdownIt>, escape: (text: string) => string) {
  md.use(footnote);
  md.options.highlight = (code, language) => {
    if (!language || !hljs.getLanguage(language) || code.length > 100000) return '';
    try { return hljs.highlight(code, { language, ignoreIllegals: true }).value; } catch { return ''; }
  };
  md.block.ruler.before('hr', 'front_matter', (state, start, end, silent) => {
    if (start !== 0 || state.src.slice(state.bMarks[start], state.eMarks[start]).trim() !== '---') return false;
    let next = start + 1;
    while (next < end && !/^(---|\.\.\.)\s*$/.test(state.src.slice(state.bMarks[next], state.eMarks[next]))) next++;
    if (next >= end) return false;
    if (silent) return true;
    const token = state.push('front_matter', 'details', 0);
    token.content = state.src.slice(state.bMarks[start + 1], state.bMarks[next]);
    token.map = [start, next + 1]; token.block = true;
    state.line = next + 1; return true;
  });
  md.renderer.rules.front_matter = (tokens, index) => `<details class="front-matter" data-source-line="1" data-source-end="${tokens[index].map![1]}"><summary data-reader-label="文档元数据">Metadata</summary><pre><code>${escape(tokens[index].content)}</code></pre></details>\n`;
  const originalQuote = md.renderer.rules.blockquote_open;
  md.renderer.rules.blockquote_open = (tokens, index, options, env, renderer) => {
    const open = originalQuote ? originalQuote(tokens, index, options, env, renderer) : renderer.renderToken(tokens, index, options);
    const kind = tokens[index].attrGet('data-alert');
    const names: Record<string, string> = { NOTE: '说明', TIP: '提示', IMPORTANT: '重要', WARNING: '警告', CAUTION: '注意' };
    return open + (kind ? `<p class="alert-title" data-reader-label="${names[kind]}">${kind}</p>` : '');
  };
  md.core.ruler.after('inline', 'reader_blocks', state => {
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i];
      if (token.type !== 'inline' || !token.children?.length) continue;
      const first = token.children[0];
      if (state.tokens[i - 2]?.type === 'list_item_open' && first.type === 'text') {
        const task = first.content.match(/^\[([ xX])\]\s+/);
        if (task) {
          first.content = first.content.slice(task[0].length);
          const checkbox = new state.Token('html_inline', '', 0);
          checkbox.content = `<input class="task-checkbox" type="checkbox" disabled${task[1].toLowerCase() === 'x' ? ' checked' : ''} aria-label="${escape(token.content.slice(task[0].length))}"> `;
          token.children.unshift(checkbox);
          state.tokens[i - 2].attrJoin('class', 'task-list-item');
        }
      }
      if (state.tokens[i - 2]?.type === 'blockquote_open' && first.type === 'text') {
        const alert = first.content.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
        if (alert) {
          const kind = alert[1].toUpperCase();
          state.tokens[i - 2].attrSet('data-alert', kind);
          state.tokens[i - 2].attrJoin('class', `markdown-alert markdown-alert-${kind.toLowerCase()}`);
          token.children.shift();
          if (token.children[0]?.type === 'softbreak') token.children.shift();
        } else if (token.children.length === 1 && /^[“「『"]/.test(first.content)) {
          // Style a short, explicitly separated attribution only. Text tokens
          // retain every original space and are still escaped and source-mapped.
          const tail = /[”」』"]\s+(——\s+[^\s。！？：:<>][^。！？：:<>]{0,39})$/u.exec(first.content);
          if (tail) {
            const credit = new state.Token('text', '', 0);
            credit.content = tail[1];
            first.content = first.content.slice(0, -credit.content.length);
            token.children.push(new state.Token('cite_open', 'cite', 1), credit, new state.Token('cite_close', 'cite', -1));
          }
        }
      }
    }
  });
}
