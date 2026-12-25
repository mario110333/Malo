// Identity of build inputs. Generated output, caches and editor files are not inputs.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const digest = createHash('sha256');
function include(name) {
  const f = path.join(root, name);
  const stat = fs.lstatSync(f);
  if (stat.isSymbolicLink()) throw new Error('Linked build input: ' + name);
  if (stat.isDirectory()) {
    for (const child of fs.readdirSync(f).sort()) {
      const full = name + '/' + child;
      if (full !== 'windows/packages') include(full);
    }
    return;
  }
  if (!stat.isFile()) throw new Error('Invalid input ' + name);
  digest.update(name + '\0').update(createHash('sha256').update(fs.readFileSync(f)).digest());
}
for (const name of ['app','components','desktop','hooks','lib','public','windows','tools/build-id.mjs',
  'tools/frame-grain.ts','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.json',
  'vite.desktop.config.ts','LICENSE','COPYRIGHT.md','THIRD_PARTY_NOTICES.md','BRANDING.md','docs/分享版使用说明.md']) include(name);
console.log(digest.digest('hex'));
