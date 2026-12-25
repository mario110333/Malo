import type { OutlineResult } from './space-outline';

// A batch of dense documents can repeat a path, heading or quoted line
// thousands of times. The dictionary is scoped to one message and never
// cached across files, grants or visits. A small response travels unchanged.
const absent = 0xffffffff;
const stride = 11;
type Packed = {
  rows: OutlineResult[];
  words: string[];
  slots: Uint32Array<ArrayBuffer>;
};
export type OutlineMessage = OutlineResult[] | Packed;

export function packOutlines(rows: OutlineResult[]): OutlineMessage {
  const links = rows.reduce(
    (n, row) => n + (row.outline?.links.length ?? 0),
    0,
  );
  if (links < 48) return rows;
  const slots = new Uint32Array(rows.length + links * stride);
  const words: string[] = [];
  const ids = new Map<string, number>();
  function id(text?: string) {
    if (text === undefined) return absent;
    const known = ids.get(text);
    if (known !== undefined) return known;
    const next = words.length;
    words.push(text);
    ids.set(text, next);
    return next;
  }
  let i = 0;
  for (const { outline } of rows) {
    slots[i++] = outline?.links.length ?? 0;
    if (!outline) continue;
    for (const { path, ref } of outline.links) {
      // Only parser output has this shape. Never strip a verified location
      // from a reference that has already gone through preview.
      if (
        'quote' in ref ||
        'passage' in ref ||
        'version' in ref ||
        'anchorLine' in ref
      )
        return rows;
      slots[i++] = id(path);
      slots[i++] = id(ref.href);
      slots[i++] = id(ref.fragment);
      slots[i++] = id(ref.label);
      slots[i++] = id(ref.context);
      slots[i++] = ref.contextOffset ?? absent;
      slots[i++] = id(ref.heading);
      slots[i++] = ref.line;
      slots[i++] = ref.column ?? absent;
      slots[i++] = ref.occurrence ?? absent;
      slots[i++] = ref.total ?? absent;
    }
  }
  return {
    rows: rows.map((row) =>
      row.outline ? { ...row, outline: { ...row.outline, links: [] } } : row,
    ),
    words,
    slots,
  };
}

export function unpackOutlines(message: OutlineMessage, expected: number) {
  const fail = (): never => {
    throw new Error('Invalid space outline batch');
  };
  const rows = Array.isArray(message) ? message : message.rows;
  if (rows.length !== expected) fail();
  if (Array.isArray(message)) return rows;
  const { words, slots } = message;
  let i = 0;
  const word = () => words[slots[i++]] ?? fail();
  const optional = () => {
    const n = slots[i++];
    return n === absent ? undefined : n;
  };
  for (const { outline } of rows) {
    const count = slots[i++];
    if (!count) continue;
    if (!outline || outline.links.length || i + count * stride > slots.length)
      return fail();
    for (let j = 0; j < count; j++) {
      const path = word();
      const href = word();
      const fragment = word();
      const label = word();
      const context = optional();
      outline.links.push({
        path,
        ref: {
          href,
          fragment,
          label,
          context:
            context === undefined ? undefined : (words[context] ?? fail()),
          contextOffset: optional(),
          heading: word(),
          line: slots[i++],
          column: optional(),
          occurrence: optional(),
          total: optional(),
        },
      });
    }
  }
  if (i !== slots.length) fail();
  return rows;
}
