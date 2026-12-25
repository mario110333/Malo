import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

// Both the storage and backup tests load the real TypeScript dependency graph.
const directory = mkdtempSync(join(tmpdir(), 'malo-library-'));
const compiled = new Set();
const target = name => join(directory, name + '.mjs');
after(() => {
  for (const name of compiled) unlinkSync(target(name));
  rmdirSync(directory);
});

function compile(name) {
  if (compiled.has(name)) return;
  compiled.add(name);
  const source = readFileSync(new URL('../../lib/' + name + '.ts', import.meta.url), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText.replace(/(from\s+['"]|import\s+['"])\.\/([\w-]+)(['"])/g, (_match, prefix, dependency, quote) => {
    compile(dependency);
    return prefix + './' + dependency + '.mjs' + quote;
  });
  writeFileSync(target(name), output);
}

export function libraryModule(name) {
  compile(name);
  return import(pathToFileURL(target(name)).href);
}
