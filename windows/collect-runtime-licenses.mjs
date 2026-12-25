import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(file, 'utf8');
const metadata = dir => JSON.parse(read(path.join(dir, 'package.json')));
const resource = name => path.join(project, 'public', name + '-third-party-notices.txt');
const normalize = text => text.replace(/\r\n/g, '\n');
const previous = new Map();
for (const name of ['upgrade', 'editor']) {
  for (const entry of normalize(read(resource(name))).split(/\n-{20}\n/)) {
    const key = entry.trim().split('\n', 1)[0];
    if (!previous.has(key)) previous.set(key, []);
    previous.get(key).push({ name, entry });
  }
}
const seen = new Set();
const notes = [];

function locate(name, from) {
  const req = createRequire(path.join(from, 'package.json'));
  try {
    return path.dirname(req.resolve(name + '/package.json'));
  } catch {
    // An exports map can hide package.json. Find the package owning the entry.
    let dir;
    try {
      dir = path.dirname(req.resolve(name));
    } catch {
      // CSS-only packages can have no Node entry.
      const folder = req.resolve.paths(name)?.map(base => path.join(base, name))
        .find(candidate => fs.existsSync(path.join(candidate, 'package.json')));
      if (folder) return fs.realpathSync(folder);
      throw new Error('Missing dependency ' + name + ' from ' + from);
    }
    while (dir !== path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, 'package.json')) && metadata(dir).name === name) return dir;
      dir = path.dirname(dir);
    }
    throw new Error('Missing package metadata for ' + name);
  }
}

function licenseTexts(dir, key) {
  const files = fs.readdirSync(dir).filter(file =>
    /^(license|licence|copying|notice|ofl)(\.|$|-)/i.test(file) &&
    !/\.[cm]?js$/i.test(file) && fs.statSync(path.join(dir, file)).isFile());
  if (files.some(file => !/^notice\b/i.test(file))) {
    const texts = files.map(file => ({ file, text: read(path.join(dir, file)) }));
    if (texts.every(({ text }) => text.trim())) return texts;
  }
  // These exact releases ship the complete MIT grant at the end of README.md.
  if (['hash.js@1.1.7', 'isarray@1.0.0', 'fastdom@1.0.12', 'strictdom@1.0.1'].includes(key)) {
    const section = read(path.join(dir, 'README.md')).split(/^#{1,6}[ \t]+license[ \t]*\r?$/im)[1]?.trim();
    if (section && /copyright/i.test(section) && section.includes('Permission is hereby granted') &&
        section.endsWith('SOFTWARE.')) return [{ file: 'README.md', text: section + '\n' }];
  }
  throw new Error('Missing license text for ' + key + '. Review upstream before packaging.');
}

function add(name, from, recurse = true) {
  const dir = locate(name, from);
  const pkg = metadata(dir);
  const key = pkg.name + '@' + pkg.version;
  if (seen.has(key)) return;
  seen.add(key);
  const texts = licenseTexts(dir, key);
  if (previous.has(key)) {
    // A heading alone cannot establish that a manually maintained entry
    // includes the upstream license and any separate NOTICE files.
    for (const { name, entry } of previous.get(key)) {
      for (const { file, text } of texts) {
        // This release offers a choice. The upgrade list uses Apache-2.0.
        if (key === 'dompurify@3.4.15' && file === 'LICENSE-MPL') continue;
        if (!entry.includes(normalize(text).trim())) {
          throw new Error('Review ' + key + '/' + file + ' in ' + resource(name));
        }
      }
    }
  } else {
    notes.push(key + '\nDeclared license: ' + pkg.license + '\n' + texts.map(t => t.text).join('\n'));
  }
  if (recurse) for (const child of Object.keys(pkg.dependencies ?? {})) add(child, dir);
}

for (const name of Object.keys(metadata(project).dependencies)) {
  add(name, project, name !== 'shadcn' && !name.startsWith('@fontsource'));
}
// app/globals.css imports this stylesheet from a build-time dependency.
add('tailwindcss', project, false);

const output = notes.join('\n\n' + '='.repeat(72) + '\n\n');
if (process.argv.includes('--check')) {
  if (normalize(read(resource('runtime'))) !== normalize(output)) {
    throw new Error('Runtime notices are stale. Run node windows/collect-runtime-licenses.mjs and review the changes.');
  }
} else {
  fs.writeFileSync(resource('runtime'), output);
}
console.log({ packages: seen.size, additionalNotices: notes.length });
