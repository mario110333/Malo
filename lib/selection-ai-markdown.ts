/** Keep user/provider text inert when reading results leave the application as Markdown. */
export function evidenceMarkdownText(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
    .replace(/([\\`*_{}[\]#!|])/gu, '\\$1');
}
export function evidenceMarkdownQuote(value: string): string {
  return evidenceMarkdownText(value).split(/\r?\n/u).map(line => `> ${line}`).join('\n');
}
