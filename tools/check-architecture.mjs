#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

// Keep these rules in code: editing a baseline must not weaken the checked scope.
export const SOURCE_ROOTS = Object.freeze(['app', 'components', 'hooks', 'lib', 'desktop']);
const UI_ROOTS = new Set(['app', 'components', 'hooks', 'desktop']);
const SOURCE_EXTENSION = /\.(?:[cm]?tsx?|[cm]?jsx?)$/i;
const DECLARATION_EXTENSION = /\.d\.[cm]?ts$/i;
const SCHEMA_VERSION = 1;
const BASELINE_RELATIVE_PATH = 'tools/architecture-baseline.json';
const normalize = value => value.replaceAll('\\', '/');
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
const edgeKey = edge => `${edge.from} -> ${edge.to}`;
const compareEdges = (a, b) => edgeKey(a).localeCompare(edgeKey(b));
const sortRows = rows => rows.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
const inProject = relative => relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative);
const isJsx = node => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);
const isFunction = node => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node);
const literalText = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
  ? node.text : undefined;

function collectFiles(root) {
  const files = [];
  function visit(directory) {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) throw new Error(`源码范围内不能静默跳过符号链接：${normalize(path.relative(root, path.join(directory, entry.name)))}`);
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (SOURCE_EXTENSION.test(entry.name) && !DECLARATION_EXTENSION.test(entry.name)) files.push(target);
    }
  }
  for (const directory of SOURCE_ROOTS) visit(path.join(root, directory));
  return files.sort((a, b) => a.localeCompare(b));
}

function compilerOptions(root) {
  const configPath = path.join(root, 'tsconfig.json');
  if (!existsSync(configPath)) return {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    allowJs: true,
    paths: { '@/*': ['./*'] },
    baseUrl: root,
  };
  const read = ts.readConfigFile(configPath, file => ts.sys.readFile(file));
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  // A fixture may deliberately contain no matching files in tsconfig's include.
  const errors = parsed.errors.filter(error => error.code !== 18003);
  if (errors.length) throw new Error(errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
  return parsed.options;
}

function aliasTargets(specifier, options, root) {
  let match = null;
  for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
    const star = pattern.indexOf('*');
    if (star < 0) {
      if (specifier === pattern) { match = { targets }; break; }
      continue;
    }
    const prefix = pattern.slice(0, star), suffix = pattern.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix) || specifier.length < prefix.length + suffix.length) continue;
    if (!match || star > match.star) match = { targets, star, value: specifier.slice(star, specifier.length - suffix.length) };
  }
  return match?.targets.map(target => path.resolve(options.baseUrl ?? options.pathsBasePath ?? root,
    match.value === undefined ? target : target.replace('*', () => match.value)));
}

function typeOnlyImport(node) {
  const clause = node.importClause;
  if (!clause) return false; // import './setup' executes the module.
  if (clause.isTypeOnly) return true;
  if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return false;
  return clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(item => item.isTypeOnly);
}

function typeOnlyExport(node) {
  return node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause) &&
    node.exportClause.elements.length > 0 && node.exportClause.elements.every(item => item.isTypeOnly));
}

function branch(node) {
  return ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isCaseClause(node) ||
    ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isCatchClause(node) ||
    (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind));
}

function isStaticExpression(node) {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) return isStaticExpression(node.expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
  if (ts.isPrefixUnaryExpression(node)) return [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(node.operator) && isStaticExpression(node.operand);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isStaticExpression);
  if (ts.isObjectLiteralExpression(node)) return node.properties.every(item => ts.isPropertyAssignment(item) &&
    !ts.isComputedPropertyName(item.name) && isStaticExpression(item.initializer));
  return false;
}

function functionName(node, source) {
  if (node.name) return node.name.getText(source);
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent)) return node.parent.name.getText(source);
  if (ts.isCallExpression(node.parent)) return `${node.parent.expression.getText(source)} callback`;
  return '<anonymous>';
}

function analyzeMetrics(source, file) {
  const text = source.text;
  const lines = text.split(/\r?\n/);
  const lineCount = lines.length - (text.endsWith('\n') ? 1 : 0);
  const jsxLines = new Set();
  const staticLines = new Set();
  const hookAliases = new Map();
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)) {
      for (const item of statement.importClause.namedBindings.elements) {
        const original = (item.propertyName ?? item.name).text;
        if (/^use[A-Z]/.test(original)) hookAliases.set(item.name.text, original);
      }
    }
  }
  const hooks = {};
  const functions = [];
  let jsxNodes = 0;
  const branches = { logic: 0, jsx: 0 };
  function hook(node) {
    if (!ts.isCallExpression(node)) return undefined;
    const name = ts.isIdentifier(node.expression) ? hookAliases.get(node.expression.text) ?? node.expression.text :
      ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : '';
    return /^use[A-Z]/.test(name) ? name : undefined;
  }
  function lineRange(node, set) {
    const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const end = source.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    for (let line = start; line <= end; line++) set.add(line);
  }
  function staticData(node) {
    if (isStaticExpression(node)) { lineRange(node, staticLines); return; }
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) staticData(node.expression);
    else if (ts.isObjectLiteralExpression(node)) {
      // A dictionary with one spread/computed value is still mostly static data.
      for (const property of node.properties) if (ts.isPropertyAssignment(property)) staticData(property.initializer);
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) staticData(element);
    } else if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      // Count literal tables passed to Set/Map/helpers, not the surrounding call's logic.
      for (const argument of node.arguments ?? []) if (ts.isArrayLiteralExpression(argument) || ts.isObjectLiteralExpression(argument)) staticData(argument);
    }
  }
  function measureFunction(node) {
    const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const end = source.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
    const result = { name: functionName(node, source), line: start, lines: end - start + 1,
      branches: { logic: 0, jsx: 0 }, jsxNodes: 0, hooks: {} };
    function visit(child, insideJsx = false) {
      if (child !== node && isFunction(child)) return; // Do not attribute a callback's branches to its parent.
      const jsx = insideJsx || isJsx(child);
      if (isJsx(child)) result.jsxNodes++;
      if (branch(child)) result.branches[jsx ? 'jsx' : 'logic']++;
      const hookName = hook(child);
      if (hookName) result.hooks[hookName] = (result.hooks[hookName] ?? 0) + 1;
      ts.forEachChild(child, next => visit(next, jsx));
    }
    visit(node);
    result.hookCount = Object.values(result.hooks).reduce((sum, count) => sum + count, 0);
    functions.push(result);
  }
  function visit(node, insideJsx = false) {
    const jsx = insideJsx || isJsx(node);
    if (isJsx(node)) { jsxNodes++; lineRange(node, jsxLines); }
    if (branch(node)) branches[jsx ? 'jsx' : 'logic']++;
    const hookName = hook(node);
    if (hookName) hooks[hookName] = (hooks[hookName] ?? 0) + 1;
    if (isFunction(node) && node.body) measureFunction(node);
    if (ts.isVariableStatement(node) && node.parent === source) {
      for (const declaration of node.declarationList.declarations) {
        if (declaration.initializer) staticData(declaration.initializer);
      }
    }
    ts.forEachChild(node, child => visit(child, jsx));
  }
  visit(source);
  const hookCount = Object.values(hooks).reduce((sum, count) => sum + count, 0);
  const nonblankLines = lines.filter(line => line.trim()).length;
  const category = jsxNodes > 0 ? 'jsx-ui' : staticLines.size >= nonblankLines * 0.4
    ? branches.logic === 0 ? 'static-data' : 'static-data-with-logic' : 'logic-or-adapter';
  return { file, lines: lineCount, nonblankLines, category, hooks, hookCount,
    branches, jsxNodes, jsxLines: jsxLines.size, staticDataLines: staticLines.size, functionCount: functions.length, functions };
}

export function findRuntimeCycles(edges) {
  const adjacency = new Map();
  for (const { from, to } of edges) {
    if (!adjacency.has(from)) adjacency.set(from, new Set());
    if (!adjacency.has(to)) adjacency.set(to, new Set());
    adjacency.get(from).add(to);
  }
  let index = 0;
  const indices = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];
  function visit(node) {
    indices.set(node, index); lowLinks.set(node, index++);
    stack.push(node); onStack.add(node);
    for (const next of [...adjacency.get(node)].sort((a, b) => a.localeCompare(b))) {
      if (!indices.has(next)) { visit(next); lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(next))); }
      else if (onStack.has(next)) lowLinks.set(node, Math.min(lowLinks.get(node), indices.get(next)));
    }
    if (lowLinks.get(node) !== indices.get(node)) return;
    const files = [];
    let item;
    do { item = stack.pop(); onStack.delete(item); files.push(item); } while (item !== node);
    files.sort((a, b) => a.localeCompare(b));
    if (files.length > 1 || adjacency.get(node).has(node)) {
      const members = new Set(files);
      cycles.push({ files, edges: edges.filter(edge => members.has(edge.from) && members.has(edge.to))
        .map(({ from, to }) => ({ from, to })).sort(compareEdges) });
    }
  }
  for (const node of [...adjacency.keys()].sort((a, b) => a.localeCompare(b))) if (!indices.has(node)) visit(node);
  return cycles.sort((a, b) => a.files.join('\n').localeCompare(b.files.join('\n')));
}

export function scanProject(projectRoot) {
  const root = path.resolve(projectRoot);
  const options = compilerOptions(root);
  const absoluteFiles = collectFiles(root);
  if (!absoluteFiles.length) throw new Error(`源码范围内没有可检查文件：${root}`);
  const fileMap = new Map(absoluteFiles.map(file => [pathKey(path.resolve(file)), normalize(path.relative(root, file))]));
  const runtimeDependencies = [];
  const typeDependencies = [];
  const externalDependencies = [];
  const assetDependencies = [];
  const moduleEntries = [];
  const unresolvedDependencies = [];
  const parseErrors = [];
  const fileMetrics = [];
  const resolutionCache = ts.createModuleResolutionCache(root, pathKey, options);
  function dependency(source, file, node, kind, specifier, typeOnly = false) {
    const location = source.getLineAndCharacterOfPosition(node.getStart(source));
    const evidence = { file, line: location.line + 1, column: location.character + 1, kind, specifier, typeOnly };
    if (specifier === undefined) {
      unresolvedDependencies.push({ ...evidence, expression: node.getText(source).slice(0, 200), reason: 'non-literal-entry' });
      return;
    }
    // A leading # may be a configured alias; only trailing queries/fragments are assets.
    const suffix = [specifier.indexOf('?'), specifier.indexOf('#', 1)].filter(index => index >= 0);
    const cleanSpecifier = suffix.length ? specifier.slice(0, Math.min(...suffix)) : specifier;
    const aliases = aliasTargets(cleanSpecifier, options, root);
    const internal = specifier.startsWith('.') || specifier.startsWith('/') || !!aliases;
    const assetQuery = /\?(?:[^#]*&)?(?:url|raw)(?:[&#=]|$)/.test(specifier);
    if (assetQuery) { assetDependencies.push(evidence); return; }
    const resolved = ts.resolveModuleName(cleanSpecifier, source.fileName, options, ts.sys, resolutionCache).resolvedModule;
    if (!resolved) {
      // TypeScript does not resolve CSS/image imports. They cannot introduce source-module cycles.
      if (internal && !SOURCE_EXTENSION.test(cleanSpecifier) && path.extname(cleanSpecifier) &&
        (aliases ?? [path.resolve(path.dirname(source.fileName), cleanSpecifier)]).some(file => ts.sys.fileExists(file))) assetDependencies.push(evidence);
      else if (!internal) externalDependencies.push({ ...evidence, resolved: false });
      else unresolvedDependencies.push({ ...evidence, reason: 'unresolved-local-module' });
      return;
    }
    const relative = normalize(path.relative(root, resolved.resolvedFileName));
    if (resolved.isExternalLibraryImport || !inProject(relative) || relative.split('/').includes('node_modules')) {
      (typeOnly ? typeDependencies : externalDependencies).push({ ...evidence, external: true, resolved: true });
      return;
    }
    if (typeOnly || DECLARATION_EXTENSION.test(relative)) {
      typeDependencies.push({ ...evidence, to: relative, declarationOnly: DECLARATION_EXTENSION.test(relative) });
      if (!typeOnly) unresolvedDependencies.push({ ...evidence, to: relative, reason: 'runtime-entry-resolved-to-declaration' });
      return;
    }
    if (!SOURCE_EXTENSION.test(relative)) { assetDependencies.push({ ...evidence, to: relative }); return; }
    const to = fileMap.get(pathKey(path.resolve(resolved.resolvedFileName)));
    if (!to) unresolvedDependencies.push({ ...evidence, to: relative, reason: 'source-outside-checked-roots' });
    else if (kind === 'module-url') moduleEntries.push({ ...evidence, from: file, to });
    else runtimeDependencies.push({ ...evidence, from: file, to });
  }
  for (const absoluteFile of absoluteFiles) {
    const file = fileMap.get(pathKey(path.resolve(absoluteFile)));
    const text = readFileSync(absoluteFile, 'utf8');
    const source = ts.createSourceFile(absoluteFile, text, ts.ScriptTarget.Latest, true);
    for (const diagnostic of source.parseDiagnostics) {
      const location = source.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
      parseErrors.push({ file, line: location.line + 1, message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n') });
    }
    function visit(node) {
      if (ts.isImportDeclaration(node)) dependency(source, file, node, 'import', literalText(node.moduleSpecifier), typeOnlyImport(node));
      else if (ts.isExportDeclaration(node) && node.moduleSpecifier) dependency(source, file, node, 'export', literalText(node.moduleSpecifier), typeOnlyExport(node));
      else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) dependency(source, file, node, 'import-equals', literalText(node.moduleReference.expression), node.isTypeOnly);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) dependency(source, file, node, 'import-type', literalText(node.argument.literal), true);
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        dependency(source, file, node, node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'dynamic-import' : 'require', literalText(node.arguments[0]));
      } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' &&
        node.arguments?.[1]?.getText(source).replaceAll(' ', '') === 'import.meta.url') {
        dependency(source, file, node, 'module-url', literalText(node.arguments[0]));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    fileMetrics.push(analyzeMetrics(source, file));
  }
  const grouped = new Map();
  for (const dependency of runtimeDependencies) {
    const key = edgeKey(dependency);
    if (!grouped.has(key)) grouped.set(key, { from: dependency.from, to: dependency.to, references: [] });
    grouped.get(key).references.push({ line: dependency.line, column: dependency.column, kind: dependency.kind, specifier: dependency.specifier });
  }
  const edges = [...grouped.values()].sort(compareEdges);
  const forbiddenEdges = new Map(edges.filter(edge => edge.from.startsWith('lib/') && UI_ROOTS.has(edge.to.split('/')[0])).map(edge => [edgeKey(edge), edge]));
  // A source URL can be a worker entry in another context, but lib still cannot load UI code.
  for (const entry of moduleEntries) {
    if (!entry.from.startsWith('lib/') || !UI_ROOTS.has(entry.to.split('/')[0])) continue;
    const key = edgeKey(entry);
    if (!forbiddenEdges.has(key)) forbiddenEdges.set(key, { from: entry.from, to: entry.to, references: [] });
    forbiddenEdges.get(key).references.push({ line: entry.line, column: entry.column, kind: entry.kind, specifier: entry.specifier });
  }
  const forbiddenDependencies = [...forbiddenEdges.values()].sort(compareEdges);
  return { schemaVersion: SCHEMA_VERSION, scope: SOURCE_ROOTS, files: [...fileMap.values()].sort((a, b) => a.localeCompare(b)),
    runtimeEdges: edges, typeDependencies: sortRows(typeDependencies), externalDependencies: sortRows(externalDependencies),
    assetDependencies: sortRows(assetDependencies), moduleEntries: sortRows(moduleEntries), unresolvedDependencies: sortRows(unresolvedDependencies),
    parseErrors: sortRows(parseErrors), forbiddenDependencies, runtimeCycles: findRuntimeCycles(edges),
    metrics: fileMetrics.sort((a, b) => a.file.localeCompare(b.file)),
    coverage: { sourceFiles: absoluteFiles.length, runtimeEdges: edges.length,
      typeReferences: typeDependencies.length, externalReferences: externalDependencies.length,
      assetReferences: assetDependencies.length, unresolvedEntries: unresolvedDependencies.length,
      moduleEntryReferences: moduleEntries.length,
      completeWithinCheckedRoots: parseErrors.length === 0 && unresolvedDependencies.length === 0 },
  };
}

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少 ${label}`);
}

function exactSourcePath(value, label) {
  requireText(value, label);
  if (value !== normalize(value) || path.posix.normalize(value) !== value || !inProject(value) ||
    ['*', '?', '[', ']', '{', '}'].some(character => value.includes(character)) || !SOURCE_ROOTS.includes(value.split('/')[0]) || !SOURCE_EXTENSION.test(value) || DECLARATION_EXTENSION.test(value)) {
    throw new Error(`${label} 必须是检查范围内的精确源码相对路径，不能使用通配或目录豁免：${value}`);
  }
}

function validateExplanation(row, label) {
  for (const key of ['owner', 'reason', 'removalCondition']) requireText(row[key], `${label}.${key}`);
}

export function validateBaseline(baseline) {
  if (!baseline || baseline.schemaVersion !== SCHEMA_VERSION) throw new Error('结构基线 schemaVersion 不兼容');
  if (!['candidate', 'accepted'].includes(baseline.status)) throw new Error('结构基线 status 必须是 candidate 或 accepted');
  if (JSON.stringify(baseline.scope) !== JSON.stringify(SOURCE_ROOTS)) throw new Error('结构基线不能改变固定源码检查范围');
  if (!Array.isArray(baseline.exceptions) || !Array.isArray(baseline.debts?.forbiddenDependencies) || !Array.isArray(baseline.debts?.runtimeCycles) || !Array.isArray(baseline.metrics)) throw new Error('结构基线缺少 exceptions/debts/metrics 数组');
  requireText(baseline.capture?.owner, 'capture.owner');
  requireText(baseline.capture?.reason, 'capture.reason');
  if (baseline.status === 'accepted') requireText(baseline.capture?.acceptance, 'capture.acceptance');
  const seenEdges = new Set();
  for (const [label, rows] of [['exceptions', baseline.exceptions], ['debts.forbiddenDependencies', baseline.debts.forbiddenDependencies]]) {
    for (const row of rows) {
      exactSourcePath(row.from, `${label}.from`); exactSourcePath(row.to, `${label}.to`); validateExplanation(row, label);
      if (!row.from.startsWith('lib/') || !UI_ROOTS.has(row.to.split('/')[0])) throw new Error(`${label} 只能记录 lib 到 UI 的精确禁止依赖边`);
      if (seenEdges.has(edgeKey(row))) throw new Error(`基线依赖边重复：${edgeKey(row)}`);
      seenEdges.add(edgeKey(row));
    }
  }
  const seenCycles = new Set();
  for (const row of baseline.debts.runtimeCycles) {
    validateExplanation(row, 'debts.runtimeCycles');
    if (!Array.isArray(row.edges) || row.edges.length === 0) throw new Error('循环债务必须逐边记录 edges');
    for (const edge of row.edges) { exactSourcePath(edge.from, 'cycle.from'); exactSourcePath(edge.to, 'cycle.to'); }
    const keys = row.edges.map(edgeKey).sort((a, b) => a.localeCompare(b));
    if (new Set(keys).size !== keys.length) throw new Error('循环债务不能有重复边');
    const cycles = findRuntimeCycles(row.edges);
    if (cycles.length !== 1 || cycles[0].edges.length !== row.edges.length) throw new Error('每条循环债务必须是一个完整且确实成环的连通分量');
    const key = keys.join('\n');
    if (seenCycles.has(key)) throw new Error('循环债务重复');
    seenCycles.add(key);
  }
  return baseline;
}

function metricSnapshot(scan) {
  return scan.metrics.map(({ functions: _functions, ...metric }) => metric);
}

export function evaluateArchitecture(scan, baseline) {
  if (baseline) validateBaseline(baseline);
  const accepted = baseline?.status === 'accepted';
  const hardFailures = scan.parseErrors.map(error => ({ kind: 'parse-error', ...error }));
  const knownDebt = [];
  const usedExceptions = [];
  const reviews = [
    ...scan.unresolvedDependencies.map(entry => ({ ...entry, kind: 'unresolved-entry', entryKind: entry.kind })),
    ...scan.moduleEntries.map(entry => ({ ...entry, kind: 'module-url-entry', entryKind: entry.kind })),
  ];
  const usedDebt = new Set();
  for (const edge of scan.forbiddenDependencies) {
    const exception = baseline?.exceptions.find(row => edgeKey(row) === edgeKey(edge));
    const debt = baseline?.debts.forbiddenDependencies.find(row => edgeKey(row) === edgeKey(edge));
    if (accepted && exception) usedExceptions.push({ ...exception, references: edge.references });
    else if (accepted && debt) { knownDebt.push({ kind: 'forbidden-dependency', ...debt, references: edge.references }); usedDebt.add(debt); }
    else hardFailures.push({ kind: 'forbidden-dependency', ...edge, pendingBaselineAcceptance: Boolean(exception || debt) });
  }
  for (const cycle of scan.runtimeCycles) {
    // A smaller surviving cycle is still covered by its accepted old edge set.
    // Any new internal edge or joined component must be reviewed independently.
    const debt = baseline?.debts.runtimeCycles.find(row => {
      const keys = new Set(row.edges.map(edgeKey));
      return cycle.edges.every(edge => keys.has(edgeKey(edge)));
    });
    if (accepted && debt) { knownDebt.push({ kind: 'runtime-cycle', ...cycle, owner: debt.owner, reason: debt.reason, removalCondition: debt.removalCondition }); usedDebt.add(debt); }
    else hardFailures.push({ kind: 'runtime-cycle', ...cycle, pendingBaselineAcceptance: Boolean(debt) });
  }
  if (baseline) {
    for (const row of baseline.exceptions) if (!scan.forbiddenDependencies.some(edge => edgeKey(edge) === edgeKey(row))) reviews.push({ kind: 'obsolete-exception', ...row });
    for (const row of [...baseline.debts.forbiddenDependencies, ...baseline.debts.runtimeCycles]) if (!usedDebt.has(row) && accepted) reviews.push({ kind: 'resolved-or-changed-debt', ...row });
    if (!accepted) reviews.push({ kind: 'candidate-baseline', message: 'G0 初始基线待整合负责人验收；候选债务与例外不会豁免硬失败。' });
    const previous = new Map(baseline.metrics.map(metric => [metric.file, metric]));
    for (const current of scan.metrics) {
      const old = previous.get(current.file);
      if (!old) { reviews.push({ kind: 'new-module', file: current.file, category: current.category }); continue; }
      const changes = {};
      for (const key of ['lines', 'hookCount', 'jsxNodes', 'jsxLines', 'staticDataLines', 'functionCount']) {
        if (current[key] > (old[key] ?? 0)) changes[key] = { before: old[key] ?? 0, after: current[key] };
      }
      for (const key of ['logic', 'jsx']) if (current.branches[key] > (old.branches?.[key] ?? 0)) changes[`${key}Branches`] = { before: old.branches?.[key] ?? 0, after: current.branches[key] };
      if (Object.keys(changes).length) reviews.push({ kind: 'metric-growth', file: current.file, category: current.category, changes });
    }
  }
  return { ...scan, baselineStatus: baseline?.status ?? 'missing', hardFailures, knownDebt, usedExceptions, reviews,
    passed: hardFailures.length === 0,
    limitations: [
      '只检查 app/components/hooks/lib/desktop 的源码；声明文件不作为运行时模块。范围外源码入口与未解析入口逐项列出。',
      '类型依赖按显式 type 语法区分；未标注 type 的导入保守作为运行时依赖，不推断编译器的隐式类型消除。',
      '字面量 import()/require() 可解析；import.meta.url 的源码 URL 单列入口引用，不能证明在调用方模块上下文执行。计算路径不做常量求值。require/URL 名称按语法识别，遮蔽绑定需审阅。',
      '外部包内部循环、C#异常处理、桥接契约校验、状态归属、语义重复与资源生命周期不由本工具证明。',
      '行数、hook、逻辑分支、JSX分支及静态数据是审阅指标，不设统一硬性长度或复杂度阈值。',
    ],
  };
}

export function createCandidateBaseline(scan, { owner, reason, exceptions = [], debts = { forbiddenDependencies: [], runtimeCycles: [] } }) {
  requireText(owner, '--owner'); requireText(reason, '--reason');
  const candidate = { schemaVersion: SCHEMA_VERSION, status: 'candidate', scope: SOURCE_ROOTS,
    capture: { at: new Date().toISOString(), owner, reason, acceptance: null },
    exceptions, debts, metrics: metricSnapshot(scan) };
  validateBaseline(candidate);
  // Only explicitly supplied, documented old findings can be recorded as candidate debt.
  // The normal scan still fails until the integration owner accepts those exact findings.
  const report = evaluateArchitecture(scan, { ...candidate, status: 'accepted', capture: { ...candidate.capture, acceptance: 'G0 candidate capture only' } });
  if (!report.passed) throw new Error('存在硬失败，不能自动建立债务基线；先逐项审阅并明确负责人、原因与解除条件。');
  return candidate;
}

export function updateBaseline(scan, baseline, { owner, reason, acceptance }) {
  requireText(owner, '--owner'); requireText(reason, '--reason'); requireText(acceptance, '--acceptance');
  validateBaseline(baseline);
  // --acceptance explicitly accepts an already documented G0 candidate, never new edges.
  const report = evaluateArchitecture(scan, { ...baseline, status: 'accepted', capture: { ...baseline.capture, acceptance } });
  if (!report.passed) throw new Error('存在新增或未验收的硬失败，拒绝更新基线；此命令不会自动接受新债务。');
  const forbidden = new Set(scan.forbiddenDependencies.map(edgeKey));
  return { ...baseline, status: 'accepted', capture: { at: new Date().toISOString(), owner, reason, acceptance },
    exceptions: baseline.exceptions.filter(row => forbidden.has(edgeKey(row))),
    debts: {
      forbiddenDependencies: baseline.debts.forbiddenDependencies.filter(row => forbidden.has(edgeKey(row))),
      runtimeCycles: baseline.debts.runtimeCycles.filter(row => {
        const keys = new Set(row.edges.map(edgeKey));
        return scan.runtimeCycles.some(cycle => cycle.edges.every(edge => keys.has(edgeKey(edge))));
      }),
    }, metrics: metricSnapshot(scan) };
}

function help() {
  return `Malo 结构检查（只读扫描，基线变更必须显式）

用法：node tools/check-architecture.mjs [选项]
  --root <目录>              项目根目录；默认当前目录
  --baseline <文件>          默认 tools/architecture-baseline.json，相对 --root
  --report <文件>            保存完整 JSON 报告，相对 --root
  --format text|json         终端输出；默认 text
  --initialize-baseline      仅在文件不存在且无硬失败时创建 G0 候选基线
  --update-baseline          已通过负责人验收后显式更新；新增硬失败时拒绝
  --owner <负责人>          初始化／更新必需
  --reason <原因>            初始化／更新必需
  --acceptance <验收记录>    更新必需；指向真实验收记录，不代表工具验证了验收内容
  --help                    显示帮助

退出码：0 硬约束通过；1 硬约束失败；2 参数、基线或扫描错误。
报告与审阅指标不自动改写基线。精确债务／例外需人工记录并经负责人验收，
不能靠更新命令接受新增违规。候选基线不豁免硬失败。`;
}

function parseArguments(argv) {
  const options = { root: process.cwd(), format: 'text' };
  const valueFlags = new Map([['--root', 'root'], ['--baseline', 'baseline'], ['--report', 'report'],
    ['--format', 'format'], ['--owner', 'owner'], ['--reason', 'reason'], ['--acceptance', 'acceptance']]);
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (valueFlags.has(flag)) {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error(`${flag} 需要参数`);
      options[valueFlags.get(flag)] = value;
    } else if (flag === '--initialize-baseline') options.initialize = true;
    else if (flag === '--update-baseline') options.update = true;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else throw new Error(`未知参数：${flag}`);
  }
  if (!['text', 'json'].includes(options.format)) throw new Error('--format 必须是 text 或 json');
  if (options.initialize && options.update) throw new Error('初始化与更新基线不能同时执行');
  if (!options.initialize && !options.update && (options.owner || options.reason || options.acceptance)) throw new Error('基线元数据只能用于显式初始化或更新');
  return options;
}

export function formatTextReport(report) {
  const coverage = report.coverage;
  const output = [`结构检查：${report.passed ? '通过' : '失败'}；基线 ${report.baselineStatus}`,
    `${coverage.sourceFiles} 个源码文件，${coverage.runtimeEdges} 条运行时边，${coverage.typeReferences} 条类型引用，${coverage.unresolvedEntries} 个未解析入口`,
    `硬失败 ${report.hardFailures.length}；既有债务 ${report.knownDebt.length}；精确例外 ${report.usedExceptions.length}；审阅项 ${report.reviews.length}`];
  for (const failure of report.hardFailures) {
    if (failure.kind === 'forbidden-dependency') output.push(`FAIL lib 反向依赖：${edgeKey(failure)}（${failure.references.map(row => row.line).join(', ')} 行）`);
    else if (failure.kind === 'runtime-cycle') output.push(`FAIL 运行时循环：${failure.edges.map(edgeKey).join('；')}`);
    else output.push(`FAIL 解析：${failure.file}:${failure.line} ${failure.message}`);
  }
  for (const entry of report.unresolvedDependencies) output.push(`REVIEW ${entry.file}:${entry.line} ${entry.reason} ${entry.specifier ?? entry.expression}`);
  for (const entry of report.moduleEntries) output.push(`REVIEW 源码 URL 入口：${entry.file}:${entry.line} -> ${entry.to}（独立列出，不当作调用方模块 import）`);
  for (const debt of report.knownDebt) output.push(`DEBT ${debt.kind}: ${debt.edges ? debt.edges.map(edgeKey).join('；') : edgeKey(debt)}；负责人 ${debt.owner}；解除 ${debt.removalCondition}`);
  for (const exception of report.usedExceptions) output.push(`EXCEPTION ${edgeKey(exception)}；负责人 ${exception.owner}；${exception.reason}；解除 ${exception.removalCondition}`);
  const growth = report.reviews.filter(row => row.kind === 'metric-growth' || row.kind === 'new-module');
  for (const review of growth) output.push(`REVIEW ${review.file} ${review.category} ${review.changes ? JSON.stringify(review.changes) : '新增模块'}`);
  const largest = [...report.metrics].sort((a, b) => b.lines - a.lines).slice(0, 8);
  output.push('审阅热点（无机械门槛；完整函数指标见 JSON）：');
  for (const metric of largest) output.push(`  ${metric.file} (${metric.category}): ${metric.lines} 行；hook ${metric.hookCount}；逻辑分支 ${metric.branches.logic}；JSX分支 ${metric.branches.jsx}；JSX覆盖 ${metric.jsxLines} 行；静态数据 ${metric.staticDataLines} 行`);
  const hookFiles = [...report.metrics].filter(metric => metric.hookCount > 0).sort((a, b) => b.hookCount - a.hookCount).slice(0, 8);
  output.push('hook 集中度热点（标准与自定义 hook 分项）：');
  for (const metric of hookFiles) output.push(`  ${metric.file}: ${metric.hookCount} 次；${JSON.stringify(metric.hooks)}`);
  const functions = report.metrics.flatMap(metric => metric.functions.map(fn => ({ ...fn, file: metric.file })))
    .sort((a, b) => b.branches.logic - a.branches.logic || b.hookCount - a.hookCount).slice(0, 8);
  output.push('逻辑函数热点（嵌套函数单独计数）：');
  for (const fn of functions) output.push(`  ${fn.file}:${fn.line} ${fn.name}: 逻辑分支 ${fn.branches.logic}；JSX分支 ${fn.branches.jsx}；hook ${fn.hookCount}`);
  output.push(coverage.completeWithinCheckedRoots ? '可解析范围内检查完成；不证明外部包及业务语义无问题。' : '存在未解析／范围外入口或解析失败；不能作为全项目无循环证明。');
  if (report.baselineStatus === 'candidate') output.push('G0 候选基线待整合负责人验收；验收后方可显式更新。');
  return output.join('\n');
}

function writeJson(target, value) {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function runCli(argv = process.argv.slice(2)) {
  try {
    const options = parseArguments(argv);
    if (options.help) { console.log(help()); return 0; }
    const root = path.resolve(options.root);
    const baselinePath = path.resolve(root, options.baseline ?? BASELINE_RELATIVE_PATH);
    const reportPath = options.report ? path.resolve(root, options.report) : undefined;
    if (reportPath && pathKey(reportPath) === pathKey(baselinePath)) throw new Error('--report 不能覆盖基线文件');
    if (reportPath && (SOURCE_EXTENSION.test(reportPath) || ['tsconfig.json', 'package.json'].includes(path.basename(reportPath)))) throw new Error('--report 不能覆盖源码或项目配置');
    if (options.initialize && existsSync(baselinePath)) throw new Error('基线已存在，初始化不会覆盖；已验收的变更使用 --update-baseline');
    if (!options.initialize && !existsSync(baselinePath)) throw new Error(`缺少结构基线：${baselinePath}；G0 使用 --initialize-baseline 显式建立候选基线`);
    let baseline = existsSync(baselinePath) ? validateBaseline(JSON.parse(readFileSync(baselinePath, 'utf8'))) : null;
    const scan = scanProject(root);
    let report = evaluateArchitecture(scan, baseline);
    if (reportPath) writeJson(reportPath, report); // Preserve actual failures without changing their baseline.
    if (options.initialize) {
      baseline = createCandidateBaseline(scan, options);
      writeJson(baselinePath, baseline);
      report = evaluateArchitecture(scan, baseline);
    } else if (options.update) {
      baseline = updateBaseline(scan, baseline, options);
      writeJson(baselinePath, baseline);
      report = evaluateArchitecture(scan, baseline);
    }
    if (reportPath && (options.initialize || options.update)) writeJson(reportPath, report);
    console.log(options.format === 'json' ? JSON.stringify(report, null, 2) : formatTextReport(report));
    return report.passed ? 0 : 1;
  } catch (error) {
    console.error(`结构检查错误：${error.message}`);
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(fileURLToPath(import.meta.url)).href) process.exitCode = runCli();
