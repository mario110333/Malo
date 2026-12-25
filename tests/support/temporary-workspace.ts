import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

interface TemporaryOwner {
  id: string;
  directory: string;
  projectRoot: string;
  receiptPath: string;
  createdAt: string;
}

async function assertWorkPath(projectRoot: string, target: string) {
  const absolute = path.resolve(target);
  const relative = path.relative(path.resolve(projectRoot, 'work'), absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Temporary path must be a child of work: ${absolute}`);
  }
  for (let cursor = absolute; ; cursor = path.dirname(cursor)) {
    const stat = await lstat(cursor).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (stat?.isSymbolicLink()) throw new Error(`Linked temporary path: ${cursor}`);
    if (path.dirname(cursor) === cursor) break;
  }
  return absolute;
}

async function treeBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    const stat = await lstat(filename);
    if (stat.isSymbolicLink()) throw new Error(`Linked temporary content: ${filename}`);
    bytes += stat.isDirectory() ? await treeBytes(filename) : stat.size;
  }
  return bytes;
}

export async function createTemporaryProfile(projectRoot = path.resolve('.'), evidenceRoot = path.resolve(projectRoot, 'work/task-lifecycle/crash-recovery'), profilePrefix = path.resolve(projectRoot, 'work/crash-profile-')): Promise<TemporaryOwner> {
  const prefix = await assertWorkPath(projectRoot, profilePrefix);
  await mkdir(path.dirname(prefix), { recursive: true });
  const evidence = await assertWorkPath(projectRoot, evidenceRoot);
  await mkdir(evidence, { recursive: true });
  const directory = await mkdtemp(prefix);
  const owner = { id: randomUUID(), directory, projectRoot, receiptPath: path.join(evidence, `${path.basename(directory)}.json`), createdAt: new Date().toISOString() };
  await writeFile(path.join(directory, '.malo-temporary-owner.json'), JSON.stringify(owner));
  return owner;
}

export async function completeTemporaryProfile(owner: TemporaryOwner, succeeded: boolean, failure?: string) {
  const receipt = { ...owner, finishedAt: new Date().toISOString(), succeeded, failure, status: 'retained', createdBytes: null as number | null, releasedBytes: 0, retainedBytes: null as number | null, cleanupError: undefined as string | undefined, retirementCondition: 'Resolve the failure, then retire this exact isolated profile after verifying its diagnostic value and released browser handles.' as string | undefined };
  try {
    const directory = await assertWorkPath(owner.projectRoot, owner.directory);
    const actual: TemporaryOwner = JSON.parse(await readFile(path.join(directory, '.malo-temporary-owner.json'), 'utf8'));
    if (actual.id !== owner.id || actual.directory !== directory) throw new Error('Temporary ownership changed.');
    receipt.createdBytes = await treeBytes(directory);
    receipt.retainedBytes = receipt.createdBytes;
    if (succeeded) {
      // A browser close can leave Windows handles briefly alive. Check every
      // file before recursive removal so an occupied profile remains intact.
      if (process.platform === 'win32') {
        await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          "$ErrorActionPreference='Stop'; Get-ChildItem -LiteralPath $env:MALO_TEMPORARY_PROFILE -Recurse -Force -File | ForEach-Object { $s=[IO.File]::Open($_.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None); $s.Dispose() }"],
        { env: { ...process.env, MALO_TEMPORARY_PROFILE: directory }, windowsHide: true });
      }
      await rm(directory, { recursive: true, force: false });
      receipt.releasedBytes = receipt.createdBytes;
      receipt.retainedBytes = 0;
      receipt.status = 'released';
      receipt.retirementCondition = undefined;
    }
  } catch (error) {
    receipt.status = 'cleanup-blocked';
    receipt.cleanupError = String(error);
  }
  await assertWorkPath(owner.projectRoot, owner.receiptPath);
  await writeFile(owner.receiptPath, JSON.stringify(receipt, null, 2));
  if (succeeded && receipt.status !== 'released') throw new Error(`Temporary profile cleanup blocked; evidence: ${owner.receiptPath}`);
  return receipt;
}
