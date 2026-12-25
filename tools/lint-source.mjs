import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { SOURCE_ROOTS } from './check-architecture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Durable evidence may include frozen/vendor bundles. Lint owned source,
// tests, tools and every root-level JS/TS config using the existing strict rules.
const targets = [...SOURCE_ROOTS, 'tests', 'tools', ...fs.readdirSync(root, { withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(?:[cm]?jsx?|[cm]?tsx?)$/i.test(entry.name))
  .map(entry => entry.name)];
const result = spawnSync(process.execPath, [path.join(root, 'node_modules/oxlint/bin/oxlint'), ...targets], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
