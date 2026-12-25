import { createRequire } from 'node:module';
import { readFileSync, existsSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
const rows = new Map(), notices = [], missing = [];
function visit(name, parent) {
  const require = createRequire(parent);
  let entry;
  try { entry = require.resolve(name); } catch {
    const file = require.resolve.paths(name).map(base => join(base, name, 'package.json')).find(existsSync);
    if (!file) throw new Error(`Cannot locate ${name}`);
    entry = realpathSync(file);
  }
  let dir = dirname(entry);
  while (!existsSync(join(dir, 'package.json')) || !JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name) {
    if (dirname(dir) === dir) throw new Error(`Cannot locate package root for ${name}`);
    dir = dirname(dir);
  }
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  const key = `${pkg.name}@${pkg.version}`;
  if (rows.has(key)) return;
  rows.set(key, { package: key, license: pkg.license });
  const license = readdirSync(dir).find(name => /^licen[cs]e(?:[.-]|$)/i.test(name));
  const readme = join(dir, 'README.md');
  const licenseText = license ? readFileSync(join(dir, license), 'utf8') : existsSync(readme) ?
    readFileSync(readme, 'utf8').match(/^## License\s+([\s\S]*Permission is hereby granted[\s\S]*)/m)?.[1] : undefined;
  if (!licenseText) missing.push(key);
  else notices.push(key + '\n\n' + licenseText);
  if (!pkg.license && licenseText?.startsWith('The MIT License')) rows.set(key, { package: key, license: 'MIT', evidence: 'license file' });
  for (const dependency of Object.keys(pkg.dependencies ?? {})) visit(dependency, file);
}
for (const name of ['codemirror', '@codemirror/lang-markdown', 'mermaid', 'highlight.js', 'markdown-it-footnote', 'prosemirror-model', 'prosemirror-state', 'prosemirror-view', 'prosemirror-commands', 'prosemirror-history', 'prosemirror-keymap', 'prosemirror-markdown', 'prosemirror-schema-list', 'prosemirror-tables']) visit(name, import.meta.url);
const output = [...rows.values()].sort((a, b) => a.package.localeCompare(b.package));
writeFileSync('work/upgrade-dependency-licenses.json', JSON.stringify({ packages: output, missing }, null, 2));
if (missing.length) throw new Error(`Missing license texts: ${missing.join(', ')}`);
writeFileSync('public/upgrade-third-party-notices.txt', notices.join('\n\n--------------------\n\n'));
console.log(JSON.stringify({ packages: output.length, licenses: [...new Set(output.map(row => row.license))] }));
