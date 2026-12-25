import ts from 'typescript';
import { readFileSync } from 'node:fs';

// Keep the node harness diskless. Use the same parser, bridge, contract,
// document source rules and dynamic imports as the desktop bundle.
const urls = new Map();
export function spaceModule(name) {
  if (urls.has(name)) return urls.get(name);
  const source = readFileSync(
    new URL('../lib/' + name + '.ts', import.meta.url),
    'utf8',
  );
  const compiled = ts
    .transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    .outputText.replace(
      /(from\s+|import\()'([^']+)'/gu,
      (_match, keyword, module) =>
        keyword +
        JSON.stringify(
          module.startsWith('./')
            ? spaceModule(module.slice(2))
            : import.meta.resolve(module),
        ),
    );
  const url =
    'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64');
  urls.set(name, url);
  return url;
}
