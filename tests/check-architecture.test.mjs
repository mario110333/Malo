import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  createCandidateBaseline, evaluateArchitecture, scanProject, updateBaseline, validateBaseline,
} from '../tools/check-architecture.mjs';

const toolPath = fileURLToPath(new URL('../tools/check-architecture.mjs', import.meta.url));
const explanation = { owner: 'fixture-owner', reason: 'Existing compatibility boundary under review', removalCondition: 'Move the dependency behind a control interface' };

function fixture(t, files, paths = { '@/*': ['./*'] }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'malo-architecture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, content) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  };
  write('tsconfig.json', JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', allowJs: true, paths } }));
  for (const [file, content] of Object.entries(files)) write(file, content);
  return { root, write, scan: () => scanProject(root), cli: (...args) => spawnSync(process.execPath,
    [toolPath, '--root', root, ...args], { encoding: 'utf8', timeout: 15000 }) };
}

function acceptedBaseline(scan, debts = { forbiddenDependencies: [], runtimeCycles: [] }, exceptions = []) {
  const baseline = createCandidateBaseline(scan, { owner: 'fixture-owner', reason: 'G0 fixture', debts, exceptions });
  return updateBaseline(scan, baseline, { owner: 'fixture-owner', reason: 'Fixture accepted', acceptance: 'fixture acceptance record' });
}

function saveBaseline(project, baseline) {
  project.write('tools/architecture-baseline.json', `${JSON.stringify(baseline, null, 2)}\n`);
  return path.join(project.root, 'tools/architecture-baseline.json');
}

test('normal UI -> hook -> data direction passes and scanning never mutates source', t => {
  const project = fixture(t, {
    'app/page.tsx': "import { useData } from '@/hooks/use-data'; export function Page() { return <div>{useData()}</div>; }",
    'hooks/use-data.ts': "import { data } from '../lib/data'; export function useData() { return data; }",
    'lib/data.ts': 'export const data = 1;',
  });
  const before = readFileSync(path.join(project.root, 'app/page.tsx'), 'utf8');
  const scan = project.scan();
  assert.equal(scan.runtimeEdges.length, 2);
  assert.equal(scan.forbiddenDependencies.length, 0);
  assert.equal(scan.runtimeCycles.length, 0);
  assert.equal(evaluateArchitecture(scan, null).passed, true);
  assert.equal(readFileSync(path.join(project.root, 'app/page.tsx'), 'utf8'), before);
});

test('lib runtime dependencies on every UI/control root are hard failures', t => {
  const project = fixture(t, {
    'lib/data.ts': "import '../app/page'; import '../components/view'; import '../hooks/use-state'; import '../desktop/main';",
    'app/page.tsx': 'export const page = 1;',
    'components/view.tsx': 'export const view = 1;',
    'hooks/use-state.ts': 'export const state = 1;',
    'desktop/main.tsx': 'export const main = 1;',
  });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.passed, false);
  assert.equal(report.hardFailures.filter(row => row.kind === 'forbidden-dependency').length, 4);
  assert.ok(report.hardFailures.every(row => row.references[0].line === 1));
});

test('DOM and third-party editor adapters are allowed without a directory exemption', t => {
  const project = fixture(t, {
    'lib/dom-adapter.ts': "import { EditorView } from '@codemirror/view'; export const view = (node: HTMLElement) => new EditorView({ parent: node }); export function focus() { document.querySelector('input')?.focus(); }",
    'lib/data.ts': "import { focus } from './dom-adapter'; export const load = focus;",
  });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.passed, true);
  assert.equal(report.usedExceptions.length, 0);
  assert.equal(report.externalDependencies[0].specifier, '@codemirror/view');
});

test('accepted exceptions allow only one documented exact edge', t => {
  const project = fixture(t, {
    'lib/adapter.ts': "import '../components/legacy';",
    'components/legacy.ts': 'export const legacy = 1;',
    'components/new.ts': 'export const next = 1;',
  });
  const exception = { from: 'lib/adapter.ts', to: 'components/legacy.ts', ...explanation };
  const baseline = acceptedBaseline(project.scan(), undefined, [exception]);
  assert.equal(evaluateArchitecture(project.scan(), baseline).usedExceptions.length, 1);
  project.write('lib/adapter.ts', "import '../components/legacy'; import '../components/new';");
  const report = evaluateArchitecture(project.scan(), baseline);
  assert.equal(report.passed, false);
  assert.equal(report.hardFailures[0].to, 'components/new.ts');
});

test('candidate exceptions are visible and do not silently suppress hard failures', t => {
  const project = fixture(t, { 'lib/adapter.ts': "import '../components/view';", 'components/view.ts': 'export const view = 1;' });
  const baseline = createCandidateBaseline(project.scan(), { owner: 'fixture-owner', reason: 'Pending G0',
    exceptions: [{ from: 'lib/adapter.ts', to: 'components/view.ts', ...explanation }] });
  const report = evaluateArchitecture(project.scan(), baseline);
  assert.equal(report.passed, false);
  assert.equal(report.hardFailures[0].pendingBaselineAcceptance, true);
  assert.ok(report.reviews.some(row => row.kind === 'candidate-baseline'));
});

test('explicit type imports, exports, mixed type-only names and import types do not create runtime edges', t => {
  const project = fixture(t, {
    'lib/types.ts': "import type { View } from '../components/view'; import { type Value } from '../components/view'; export type { View } from '../components/view'; export { type Value } from '../components/view'; export type * from '../components/view'; type Other = import('../components/view').View; import type Legacy = require('../components/view'); export type All = View | Value | Other | Legacy.View;",
    'components/view.ts': "import '../lib/types'; export type View = {}; export type Value = {};",
  });
  const scan = project.scan();
  assert.equal(scan.typeDependencies.length, 7);
  assert.equal(scan.runtimeEdges.length, 1);
  assert.equal(scan.runtimeCycles.length, 0);
  assert.equal(evaluateArchitecture(scan, null).passed, true);
});

test('mixed type/value imports and re-exports, namespace and default imports remain runtime edges', t => {
  const project = fixture(t, {
    'lib/mixed.ts': "import Default, { type View, value } from '@/components/view'; export { type View, value } from '@/components/view'; import * as all from '../components/view'; import {} from '../components/view'; export * from '../components/view'; export const result = [Default, value, all];",
    'components/view.ts': 'export type View = {}; export const value = 1; export default value;',
  });
  const scan = project.scan();
  assert.equal(scan.runtimeEdges.length, 1);
  assert.equal(scan.runtimeEdges[0].references.length, 5);
  assert.equal(evaluateArchitecture(scan, null).hardFailures.length, 1);
});

test('relative extensions, directory indexes, @ aliases and configured # aliases resolve via tsconfig', t => {
  const project = fixture(t, {
    'app/page.ts': "import '../lib/value.js'; import '@/components/widget'; import '#data/value';",
    'lib/value.ts': 'export const value = 1;',
    'components/widget/index.tsx': 'export const widget = 1;',
  }, { '@/*': ['./*'], '#data/*': ['./lib/*'] });
  const scan = project.scan();
  assert.equal(scan.unresolvedDependencies.length, 0);
  assert.deepEqual(scan.runtimeEdges.map(row => row.to), ['components/widget/index.tsx', 'lib/value.ts']);
  assert.equal(scan.runtimeEdges.find(row => row.to === 'lib/value.ts').references.length, 2);
});

test('literal dynamic imports and require create runtime edges while computed entries require review', t => {
  const project = fixture(t, {
    'lib/lazy.ts': "export async function load(name: string) { await import('../components/view'); await import(`../components/view`); require('../components/view'); return import(name); }",
    'components/view.ts': 'export const view = 1;',
  });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.hardFailures.length, 1);
  assert.equal(report.runtimeEdges[0].references.length, 3);
  assert.equal(report.unresolvedDependencies.length, 1);
  assert.equal(report.unresolvedDependencies[0].reason, 'non-literal-entry');
  assert.equal(report.coverage.completeWithinCheckedRoots, false);
});

test('an unresolved dynamic entry is a review item and is never an automatic hard failure', t => {
  const project = fixture(t, { 'lib/lazy.ts': 'export const load = (name: string) => import(name);' });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.passed, true);
  assert.equal(report.reviews[0].kind, 'unresolved-entry');
  assert.equal(report.coverage.completeWithinCheckedRoots, false);
});

test('static, literal dynamic, re-export and self-import cycles are hard failures', t => {
  const project = fixture(t, {
    'lib/a.ts': "export { b } from './b';",
    'lib/b.ts': "export const b = () => import('./a');",
    'lib/self.ts': "import './self';",
  });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.runtimeCycles.length, 2);
  assert.equal(report.hardFailures.filter(row => row.kind === 'runtime-cycle').length, 2);
  assert.equal(report.runtimeCycles.find(row => row.files.includes('lib/self.ts')).edges.length, 1);
});

test('accepted cycle debt covers exact old edges; a new edge in the same component fails', t => {
  const project = fixture(t, {
    'lib/a.ts': "import './b';",
    'lib/b.ts': "import './c';",
    'lib/c.ts': "import './a';",
  });
  const scan = project.scan();
  const baseline = acceptedBaseline(scan, { forbiddenDependencies: [], runtimeCycles: [{ edges: scan.runtimeCycles[0].edges, ...explanation }] });
  assert.equal(evaluateArchitecture(scan, baseline).knownDebt.length, 1);
  project.write('lib/a.ts', "import './b'; import './c';");
  const report = evaluateArchitecture(project.scan(), baseline);
  assert.equal(report.hardFailures[0].kind, 'runtime-cycle');
  assert.equal(report.hardFailures[0].edges.length, 4);
});

test('removing old cycle edges preserves covered surviving debt and later removes resolved debt', t => {
  const project = fixture(t, {
    'lib/a.ts': "import './b'; import './c';",
    'lib/b.ts': "import './a';",
    'lib/c.ts': "import './a';",
  });
  const scan = project.scan();
  const baseline = acceptedBaseline(scan, { forbiddenDependencies: [], runtimeCycles: [{ edges: scan.runtimeCycles[0].edges, ...explanation }] });
  project.write('lib/c.ts', 'export const c = 1;');
  const smaller = evaluateArchitecture(project.scan(), baseline);
  assert.equal(smaller.passed, true);
  assert.equal(smaller.knownDebt[0].edges.length, 2);
  project.write('lib/b.ts', 'export const b = 1;');
  const resolved = evaluateArchitecture(project.scan(), baseline);
  assert.equal(resolved.passed, true);
  assert.ok(resolved.reviews.some(row => row.kind === 'resolved-or-changed-debt'));
  const updated = updateBaseline(project.scan(), baseline, { owner: 'fixture-owner', reason: 'Cycle removed', acceptance: 'E1 evidence' });
  assert.equal(updated.debts.runtimeCycles.length, 0);
});

test('candidate debt needs explicit acceptance and cannot be expanded during update', t => {
  const project = fixture(t, { 'lib/a.ts': "import './b';", 'lib/b.ts': "import './a';" });
  const scan = project.scan();
  const baseline = createCandidateBaseline(scan, { owner: 'fixture-owner', reason: 'G0 pending',
    debts: { forbiddenDependencies: [], runtimeCycles: [{ edges: scan.runtimeCycles[0].edges, ...explanation }] } });
  assert.equal(evaluateArchitecture(scan, baseline).passed, false);
  assert.throws(() => updateBaseline(scan, baseline, { owner: 'fixture-owner', reason: 'No acceptance' }), /acceptance/);
  const accepted = updateBaseline(scan, baseline, { owner: 'fixture-owner', reason: 'G0 accepted', acceptance: 'G0 evidence' });
  assert.equal(evaluateArchitecture(scan, accepted).passed, true);
  project.write('lib/a.ts', "import './b'; import './a';");
  assert.throws(() => updateBaseline(project.scan(), baseline, { owner: 'fixture-owner', reason: 'Unreviewed edge', acceptance: 'G0 evidence' }), /拒绝更新/);
});

test('baseline entries reject wildcard exemptions, missing explanations and unrepresentative cycle sets', t => {
  const project = fixture(t, { 'lib/a.ts': 'export const value = 1;' });
  const baseline = createCandidateBaseline(project.scan(), { owner: 'fixture-owner', reason: 'G0' });
  const exception = { from: 'lib/*', to: 'components/view.ts', ...explanation };
  assert.throws(() => validateBaseline({ ...baseline, exceptions: [exception] }), /精确源码/);
  assert.throws(() => validateBaseline({ ...baseline, exceptions: [{ ...exception, from: 'lib/a.ts', owner: '' }] }), /owner/);
  assert.throws(() => validateBaseline({ ...baseline, scope: ['lib'] }), /固定源码/);
  assert.throws(() => validateBaseline({ ...baseline, debts: { forbiddenDependencies: [], runtimeCycles: [{ edges: [{ from: 'lib/a.ts', to: 'lib/b.ts' }], ...explanation }] } }), /确实成环/);
});

test('metrics separate function logic, nested callbacks, JSX, hooks and static data without length failure', t => {
  const project = fixture(t, {
    'components/view.tsx': "import { useState as state, useEffect } from 'react';\nexport function View() {\n const [value] = state(1);\n useEffect(() => { if (value) console.log(value); });\n if (value < 0) return null;\n return <div>{value ? <span/> : <b/>}</div>;\n}\n",
    'lib/constants.ts': `export const words = [\n${Array.from({ length: 1200 }, (_, index) => ` 'word-${index}',`).join('\n')}\n];\n`,
  });
  const report = evaluateArchitecture(project.scan(), null);
  const view = report.metrics.find(row => row.file === 'components/view.tsx');
  const main = view.functions.find(row => row.name === 'View');
  const callback = view.functions.find(row => row.name === 'useEffect callback');
  const data = report.metrics.find(row => row.file === 'lib/constants.ts');
  assert.equal(view.hooks.useState, 1);
  assert.equal(view.hooks.useEffect, 1);
  assert.equal(main.branches.logic, 1);
  assert.equal(main.branches.jsx, 1);
  assert.equal(callback.branches.logic, 1);
  assert.equal(data.category, 'static-data');
  assert.equal(data.staticDataLines, 1202);
  assert.equal(data.lines, 1202);
  assert.equal(report.passed, true);
});

test('metric growth is review-only and reports module responsibilities', t => {
  const project = fixture(t, { 'app/page.tsx': 'export const Page = () => <div/>;\n' });
  const baseline = acceptedBaseline(project.scan());
  project.write('app/page.tsx', "import { useState } from 'react';\nexport function Page() { const [v] = useState(0); return <div>{v ? <i/> : <b/>}</div>; }\n");
  const report = evaluateArchitecture(project.scan(), baseline);
  assert.equal(report.passed, true);
  const growth = report.reviews.find(row => row.kind === 'metric-growth');
  assert.equal(growth.category, 'jsx-ui');
  assert.deepEqual(growth.changes.hookCount, { before: 0, after: 1 });
  assert.ok(growth.changes.jsxBranches);
});

test('static dictionaries keep their data classification when composed with spreads and a small helper', t => {
  const project = fixture(t, {
    'lib/messages.ts': "const base = { shared: 'Shared' };\nexport const messages = {\n ...base,\n hello: ['Hello', '你好'],\n bye: ['Goodbye', '再见'],\n title: ['Title', '标题'],\n label: ['Label', '标签'],\n};\nexport const tags = new Set(['title', 'label']);\nexport function resolve(v: boolean) { return v ? messages.hello : messages.bye; }\n",
  });
  const scan = project.scan();
  const metric = scan.metrics[0];
  assert.equal(metric.category, 'static-data-with-logic');
  assert.equal(metric.staticDataLines, 6);
  assert.equal(metric.branches.logic, 1);
  assert.equal(evaluateArchitecture(scan, null).passed, true);
});

test('parse errors fail rather than implying complete coverage', t => {
  const project = fixture(t, { 'lib/broken.ts': 'export function broken( {' });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.passed, false);
  assert.ok(report.hardFailures.some(row => row.kind === 'parse-error'));
  assert.equal(report.coverage.completeWithinCheckedRoots, false);
});

test('style aliases require real files and respect exact and longest-prefix paths', t => {
  const scan = fixture(t, {
    'app/page.tsx': "import '@/app/main.css'; import '@theme.css'; import '@/app/missing.css'; import '@/missing.ts';",
    'app/main.css': 'body {}', 'other/missing.css': 'body {}',
  }, { '@/*': ['./other/*'], '@/app/*': ['./missing/*', './app/*'], '@theme.css': ['./app/main.css'] }).scan();
  assert.equal(scan.assetDependencies.length, 2);
  assert.equal(scan.unresolvedDependencies.length, 2);
  assert.equal(scan.runtimeEdges.length, 0);
});

test('unresolved local modules, out-of-scope code and runtime declarations are visible coverage limits', t => {
  const project = fixture(t, {
    'lib/a.ts': "import './missing'; import '../outside/helper'; import './contract';",
    'outside/helper.ts': 'export const helper = 1;',
    'lib/contract.d.ts': 'export declare const contract: number;',
  });
  const scan = project.scan();
  assert.deepEqual(scan.unresolvedDependencies.map(row => row.reason), ['unresolved-local-module', 'source-outside-checked-roots', 'runtime-entry-resolved-to-declaration']);
  assert.deepEqual(scan.files, ['lib/a.ts']);
  assert.equal(scan.coverage.completeWithinCheckedRoots, false);
});

test('worker source URLs are listed independently and do not create false module cycles', t => {
  const project = fixture(t, {
    'lib/search.ts': "export const worker = () => new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });",
    'lib/search.worker.ts': "import { worker } from './search'; export const ref = worker;",
  });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.runtimeEdges.length, 1);
  assert.equal(report.moduleEntries.length, 1);
  assert.equal(report.runtimeCycles.length, 0);
  assert.ok(report.reviews.some(row => row.kind === 'module-url-entry'));
  assert.equal(report.passed, true);
});

test('source URL entry separation cannot bypass the lib-to-UI dependency rule', t => {
  const project = fixture(t, {
    'lib/search.ts': "export const worker = () => new Worker(new URL('../components/search.worker.ts', import.meta.url), { type: 'module' });",
    'components/search.worker.ts': 'export const worker = 1;',
  });
  const report = evaluateArchitecture(project.scan(), null);
  assert.equal(report.runtimeEdges.length, 0);
  assert.equal(report.moduleEntries.length, 1);
  assert.equal(report.hardFailures[0].kind, 'forbidden-dependency');
  assert.equal(report.hardFailures[0].references[0].kind, 'module-url');
});

test('CLI read-only check emits real JSON evidence and preserves baseline bytes', t => {
  const project = fixture(t, { 'lib/value.ts': 'export const value = 1;' });
  const baselinePath = saveBaseline(project, acceptedBaseline(project.scan()));
  const before = readFileSync(baselinePath, 'utf8');
  const result = project.cli('--format', 'json', '--report', 'output/architecture.json');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).passed, true);
  assert.equal(JSON.parse(readFileSync(path.join(project.root, 'output/architecture.json'), 'utf8')).coverage.sourceFiles, 1);
  assert.equal(readFileSync(baselinePath, 'utf8'), before);
});

test('CLI initialization is explicit, creates candidate only and refuses overwrite or undisclosed debt', t => {
  const project = fixture(t, { 'lib/value.ts': 'export const value = 1;' });
  assert.equal(project.cli().status, 2);
  const created = project.cli('--initialize-baseline', '--owner', 'fixture-owner', '--reason', 'G0 candidate');
  assert.equal(created.status, 0, created.stderr);
  const baselinePath = path.join(project.root, 'tools/architecture-baseline.json');
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  assert.equal(baseline.status, 'candidate');
  assert.equal(baseline.capture.acceptance, null);
  assert.equal(project.cli('--initialize-baseline', '--owner', 'fixture-owner', '--reason', 'Overwrite').status, 2);
  const broken = fixture(t, { 'lib/a.ts': "import './b';", 'lib/b.ts': "import './a';" });
  assert.equal(broken.cli('--initialize-baseline', '--owner', 'fixture-owner', '--reason', 'Accept silently').status, 2);
  assert.throws(() => readFileSync(path.join(broken.root, 'tools/architecture-baseline.json')));
});

test('CLI failed checks and baseline updates keep exact failure evidence and cannot auto-accept it', t => {
  const project = fixture(t, { 'lib/a.ts': 'export const value = 1;', 'components/view.ts': 'export const view = 1;' });
  const baselinePath = saveBaseline(project, acceptedBaseline(project.scan()));
  const before = readFileSync(baselinePath, 'utf8');
  project.write('lib/a.ts', "import '../components/view';");
  const checked = project.cli('--report', 'output/failed.json');
  assert.equal(checked.status, 1);
  assert.equal(JSON.parse(readFileSync(path.join(project.root, 'output/failed.json'), 'utf8')).hardFailures[0].kind, 'forbidden-dependency');
  const update = project.cli('--update-baseline', '--owner', 'fixture-owner', '--reason', 'Attempt update', '--acceptance', 'unrelated record', '--report', 'output/update-failed.json');
  assert.equal(update.status, 2);
  assert.match(update.stderr, /拒绝更新/);
  assert.equal(readFileSync(baselinePath, 'utf8'), before);
  assert.equal(JSON.parse(readFileSync(path.join(project.root, 'output/update-failed.json'), 'utf8')).passed, false);
});

test('CLI explicit accepted update records owner/reason/evidence and prunes resolved exact exceptions', t => {
  const project = fixture(t, { 'lib/a.ts': "import '../components/view';", 'components/view.ts': 'export const view = 1;' });
  const baselinePath = saveBaseline(project, acceptedBaseline(project.scan(), undefined,
    [{ from: 'lib/a.ts', to: 'components/view.ts', ...explanation }]));
  project.write('lib/a.ts', 'export const value = 1;\n');
  assert.equal(project.cli('--update-baseline', '--owner', 'fixture-owner', '--reason', 'Resolved boundary').status, 2);
  const updated = project.cli('--update-baseline', '--owner', 'fixture-owner', '--reason', 'Resolved boundary', '--acceptance', 'docs/E1.md');
  assert.equal(updated.status, 0, updated.stderr);
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  assert.equal(baseline.status, 'accepted');
  assert.equal(baseline.exceptions.length, 0);
  assert.equal(baseline.capture.acceptance, 'docs/E1.md');
});

test('CLI protects baseline from report path collisions and rejects invalid options', t => {
  const project = fixture(t, { 'lib/value.ts': 'export const value = 1;' });
  const baselinePath = saveBaseline(project, acceptedBaseline(project.scan()));
  const before = readFileSync(baselinePath, 'utf8');
  assert.equal(project.cli('--report', 'tools/architecture-baseline.json').status, 2);
  assert.equal(project.cli('--report', 'lib/value.ts').status, 2);
  assert.equal(project.cli('--report', 'tsconfig.json').status, 2);
  assert.equal(project.cli('--update-baseline', '--initialize-baseline').status, 2);
  assert.equal(project.cli('--unknown').status, 2);
  assert.equal(project.cli('--format', 'yaml').status, 2);
  assert.equal(project.cli('--report').status, 2);
  assert.equal(readFileSync(baselinePath, 'utf8'), before);
});
