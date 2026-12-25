import type { Token } from 'markdown-it';

// Compact lookup hints only. A match never becomes a relation without checking
// both raw lines again. No whole source string is retained by a substring.
function phraseKey(value: string): string {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return value.length + ':' + a + ':' + b;
}

export function phraseText(source: string) {
  return source.replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d+[.)])\s+)?/u, '');
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Operate on the reader's inline tokens. A soft line break separates words
// except between CJK glyphs. Source line numbers remain in the original file.
// A hard break ends the run. Non-prose spans disqualify their own sentence.
export function* paragraphPhrases(tokens: Token[], start: number) {
  let line = start, text = '', soft = false, inLink = false, oversized = false;
  const rows: Array<{ offset: number; line: number }> = [];
  function* flush() {
    if (!text) return;
    let offset = 0, row = 0;
    for (const end of text.matchAll(/[。！？]|[.!?](?=\s)|$/gu)) {
      const stop = end.index + end[0].length;
      while (offset < stop && /\s/u.test(text[offset])) offset++;
      while (row + 1 < rows.length && rows[row + 1].offset <= offset) row++;
      const quote = text.slice(offset, stop).trimEnd();
      if (quote.length >= 16 && quote.length <= 240 &&
          !/[<>[\]|`]/u.test(quote) && /[\p{L}\p{N}]{2}/u.test(quote))
        yield { key: phraseKey(quote), quote, line: rows[row].line };
      offset = stop;
    }
    text = '';
    rows.length = 0;
  }
  for (const token of tokens) {
    if (token.type === 'softbreak' || token.type === 'hardbreak') {
      if (token.type === 'hardbreak' || /[。！？.!?]$/u.test(text.trimEnd()))
        yield* flush();
      oversized = false;
      line++;
      soft = !!text;
      continue;
    }
    if (/^(?:strong|em|s)_(?:open|close)$/.test(token.type)) continue;
    if (token.type === 'link_close') { inLink = false; continue; }
    if (inLink || oversized) continue;
    if (token.type === 'link_open') inLink = true;
    const chunk = token.type === 'text' ? token.content : '[]';
    if (!chunk) continue;
    if (soft && !(cjk.test(text.slice(-1)) && cjk.test(chunk[0]))) text += ' ';
    if (soft || !rows.length) rows.push({ offset: text.length, line });
    soft = false;
    if (text.length + chunk.length > 8192) {
      oversized = true;
      text = '';
      rows.length = 0;
    } else text += chunk;
  }
  yield* flush();
}
