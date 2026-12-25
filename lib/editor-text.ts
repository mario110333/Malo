// CodeMirror offsets use LF. Keep untouched original line endings byte-for-byte.
export function applyTextChanges(
  raw: string,
  changes: { from: number; to: number; text: string }[],
) {
  // Changes arrive in ascending LF offsets. Walk only as far as their last
  // boundary rather than allocating one array entry per source character.
  let rawOffset = 0,
    normalizedOffset = 0;
  const offset = (target: number) => {
    while (normalizedOffset < target && rawOffset < raw.length) {
      if (raw[rawOffset] === '\r' && raw[rawOffset + 1] === '\n') rawOffset++;
      rawOffset++;
      normalizedOffset++;
    }
    return rawOffset;
  };
  const newline = raw.match(/\r\n|\r|\n/)?.[0] ?? '\n';
  let result = '',
    cursor = 0;
  for (const change of changes) {
    result +=
      raw.slice(cursor, offset(change.from)) +
      change.text.replace(/\r\n|\r|\n/g, newline);
    cursor = offset(change.to);
  }
  return result + raw.slice(cursor);
}
