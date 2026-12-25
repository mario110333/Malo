// Copy only the fixed PDF.js runtime data, preserving upstream licenses.
// Run explicitly; no network, npm installation or product build is performed.
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile, copyFile, unlink } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'node_modules/pdfjs-dist');
const destination = join(root, 'public/document-engines/pdfjs');
const expectedVersion = '6.4.299';
const packageInfo = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
if (packageInfo.version !== expectedVersion) throw new Error(`pdf-resource-version-mismatch:${packageInfo.version}`);
const files = [];
const excluded = new Set(['wasm/quickjs-eval.js', 'wasm/quickjs-eval.wasm']);
for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  for (const entry of (await readdir(join(source, directory), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isFile()) throw new Error('unexpected-pdf-resource-directory');
    const relative = `${directory}/${entry.name}`;
    if (!excluded.has(relative)) files.push(relative);
  }
}
files.push('LICENSE');
const removed = [];
// These two previously managed files are explicitly outside this adapter's
// no-scripting scope. Other unknown files still fail instead of being deleted.
for (const relative of excluded) {
  try { await unlink(join(destination, relative)); removed.push(relative); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const allowed = new Set([...files, 'manifest.json']);
async function inspectExisting(directory, prefix = '') {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    const relative = `${prefix}${entry.name}`;
    if (entry.isDirectory() && ['cmaps', 'standard_fonts', 'wasm', 'iccs'].includes(relative)) await inspectExisting(join(directory, entry.name), `${relative}/`);
    else if (!entry.isFile() || !allowed.has(relative)) throw new Error(`pdf-resource-unmanaged-file:${relative}`);
  }
}
await inspectExisting(destination);
const manifest = { schema: 1, version: expectedVersion, files: {} };
for (const relative of files) {
  const bytes = await readFile(join(source, relative));
  await mkdir(dirname(join(destination, relative)), { recursive: true });
  await copyFile(join(source, relative), join(destination, relative));
  manifest.files[relative] = { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}
await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
process.stdout.write(JSON.stringify({ version: expectedVersion, files: files.length, bytes: Object.values(manifest.files).reduce((sum, file) => sum + file.bytes, 0), destination, excluded: [...excluded], removed }) + '\n');
