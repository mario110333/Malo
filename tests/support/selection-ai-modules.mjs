import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Pure modules run without starting a browser or sharing writable dependencies.
const urls = new Map();
export function selectionAiModule(name) {
  if (urls.has(name)) return urls.get(name);
  const source = readFileSync(new URL(`../../lib/${name}.ts`, import.meta.url), 'utf8');
  const compiled = stripTypeScriptTypes(source)
    .replace("import catalog from './ai-provider-catalog.json';", () => 'const catalog = ' + readFileSync(new URL('../../lib/ai-provider-catalog.json',import.meta.url),'utf8') + ';')
    .replace(/from '(\.\/(?:selection-ai-[^']+|ai-selection|ai-providers|ai-cloud-platforms|ai-lm-studio|document-date))'/gu,
    (_match, dependency) => `from '${selectionAiModule(dependency.slice(2))}'`);
  const url = `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`;
  urls.set(name, url);
  return url;
}
