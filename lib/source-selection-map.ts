import type MarkdownIt from 'markdown-it';
type MarkdownParser = ReturnType<typeof MarkdownIt>;
type Token = ReturnType<MarkdownParser['parse']>[number];

// Runs only for source preview. UTF-16 offsets use CodeMirror's normalized LF document.
// Ambiguous/unsupported tokens retain their existing block line mapping.
export function installSelectionMap(md: MarkdownParser, source: string, tokens: Token[]) {
  mapSelectionTokens(md,source,tokens);
  installMapRenderer(md);
}

export function mapSelectionTokens(md:MarkdownParser,source:string,tokens:Token[]){
  if (source.length > 400000) return;
  const normalized = source.replace(/\r\n?/g, '\n').replaceAll(String.fromCharCode(0), '\ufffd');
  const lines = normalized.split('\n'), starts: number[] = [];
  let offset = 0;
  for (const line of lines) { starts.push(offset); offset += line.length + 1; }
  const used = new Map<number, number>();
  for (const inline of tokens) {
    if (inline.type !== 'inline' || !inline.map || !inline.children) continue;
    const rawMap: number[] = [];
    const contentLines = inline.content.split('\n');
    let valid = true;
    for (let n = 0; n < contentLines.length; n++) {
      const line = inline.map[0] + n, text = contentLines[n], original = lines[line] ?? '';
      const at = original.indexOf(text, used.get(line) ?? 0);
      if (at < 0) { valid = false; break; }
      for (let k = 0; k < text.length; k++) rawMap.push(starts[line] + at + k);
      if (n < contentLines.length - 1) rawMap.push(starts[line] + original.length);
      used.set(line, at + text.length);
    }
    if (!valid) continue;
    let decoded = ''; const locations: number[] = [], ends: number[] = [];
    for (let at = 0; at < inline.content.length;) {
      const rest = inline.content.slice(at);
      const match = /^(?:\\[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]|&(?:#x[\da-f]+|#\d+|[a-z][\da-z]+);)/i.exec(rest);
      const raw = match?.[0] ?? inline.content[at];
      const value = match ? md.utils.unescapeAll(raw) : raw;
      for (let k = 0; k < value.length; k++) { locations.push(rawMap[at]); ends.push((rawMap[at + raw.length - 1] ?? rawMap[at]) + 1); }
      decoded += value; at += raw.length;
    }
    let cursor = 0;
    for (const child of inline.children) {
      if(child.nesting<0 && child.markup && decoded.startsWith(child.markup,cursor))cursor+=child.markup.length;
      if(child.type==='image'){const begin=decoded.indexOf('![',cursor),close=begin>=0?decoded.indexOf(']',begin+2):-1;if(close>=0){cursor=close+1;if(decoded[cursor]==='('){let depth=1;cursor++;while(cursor<decoded.length&&depth){if(decoded[cursor]==='(')depth++;if(decoded[cursor]===')')depth--;cursor++;}}}continue;}
      if (child.type === 'link_close') {
        if (decoded[cursor] === ']') {
          cursor++;
          if (decoded[cursor] === '(') { let depth = 1; cursor++; while (cursor < decoded.length && depth) { if (decoded[cursor] === '(') depth++; if (decoded[cursor] === ')') depth--; cursor++; } }
          else if (decoded[cursor] === '[') { const end = decoded.indexOf(']', cursor + 1); if (end >= 0) cursor = end + 1; }
        } else if (decoded[cursor] === '>') cursor++;
        continue;
      }
      if (child.type === 'softbreak' || child.type === 'hardbreak') { const at = decoded.indexOf('\n', cursor); if (at >= 0) cursor = at + 1; continue; }
      if (!child.content || !['text','code_inline','math_inline','image'].includes(child.type)) continue;
      const at = decoded.indexOf(child.content, cursor);
      if (at < 0) { if (child.type === 'text' || child.type === 'code_inline') break; continue; }
      cursor = at + child.content.length;
      if (child.type === 'image') { const end = decoded.indexOf(')', cursor); if (end >= 0) cursor = end + 1; continue; }
      if (child.type === 'math_inline') continue;
      const from = locations.slice(at, cursor), to = ends.slice(at, cursor);
      child.meta = { ...child.meta, sourceSelection: { from, to } };
    }
  }
}

function installMapRenderer(md:MarkdownParser){
  for (const name of ['text','code_inline']) {
    const original = md.renderer.rules[name]!;
    md.renderer.rules[name] = (items, index, options, env, self) => {
      const html = original(items, index, options, env, self);
      const map = items[index].meta?.sourceSelection as {from:number[];to:number[]} | undefined;
      if (!map?.from.length) return html;
      const from = map.from[0], end = map.to.at(-1)!;
      const linear = map.from.every((value, i) => value === from + i && map.to[i] === value + 1);
      return `<span data-source-from="${from}" data-source-to="${end}"${linear ? '' : ` data-source-offsets="${map.from.map((value,i)=>`${value}:${map.to[i]}`).join(',')}"`}>${html}</span>`;
    };
  }
}
