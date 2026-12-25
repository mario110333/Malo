import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import type { ExternalSourceStoreFixture } from './support/external-source-store-fixture';
import type { DraftResource } from '../lib/structured-draft-store';
import type { ReaderSnapshot } from '../lib/reader-storage';

const fixtureUrl =
  '/@fs/' +
  resolve('tests/support/external-source-store-fixture.ts').replace(/\\/g, '/');
type HarnessWindow = Window & { externalSources: ExternalSourceStoreFixture };
test.beforeEach(async ({ page }) => {
  await page.route('**/__external-source-store__', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>External source storage contract</title>',
    }),
  );
  await page.goto('/__external-source-store__');
  await page.evaluate(async (url) => {
    const { externalSourceStoreFixture } = (await import(
      /* @vite-ignore */ url
    )) as typeof import('./support/external-source-store-fixture');
    (window as unknown as HarnessWindow).externalSources =
      await externalSourceStoreFixture();
  }, fixtureUrl);
});
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => {
    await (window as unknown as HarnessWindow).externalSources?.shutdown();
  });
});

test('same-byte relinking and missing observations preserve saved, working, recognition and unrelated source identities', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      before = structuredClone(h.doc()),
      raw = await h.raw();
    const plan = await h.controller.prepare(
      before.id,
      'source-1',
      h.originalFile(),
      'D:\\资料\\重新找到.png',
    );
    const linked = structuredClone(await h.controller.accept(plan));
    await h.controller.observe(before.id, 'source-1', {
      status: 'missing',
      expectedLink: linked.sourceLinks![0],
    });
    return {
      before,
      plan,
      linked,
      missing: h.doc(),
      durable: await h.durable(),
      rawBefore: raw,
      rawAfter: await h.raw(),
    };
  });
  expect(value.plan.sameVersion).toBe(true);
  expect(value.plan.source).toEqual(value.before.recognition!.spec.source);
  for (const doc of [value.linked, value.missing]) {
    expect(doc.structured).toEqual(value.before.structured);
    expect(doc.recognition).toEqual(value.before.recognition);
  }
  expect(value.linked.sourceLinks![0]).toMatchObject({
    sourceId: 'source-1',
    path: 'D:\\资料\\重新找到.png',
    status: 'linked',
    pageCount: 1,
  });
  expect(value.missing.sourceLinks![0]).toMatchObject({ status: 'missing' });
  expect(value.missing.sourceLinks![0].observedVersion).toBeUndefined();
  expect(value.rawAfter.resources).toEqual(value.rawBefore.resources);
  expect(value.rawAfter.version).toBe(2);
  expect(
    value.durable.imported.find((doc) => doc.id === value.before.id),
  ).toEqual(value.missing);
});

test('new bytes retain the latest manual saved-working content, old accepted results, history, view and all original bytes without OCR', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      before = structuredClone(h.doc());
    const file = await h.image('A genuinely different byte version');
    const plan = await h.controller.prepare(
      before.id,
      'source-1',
      file,
      'D:\\资料\\新版.png',
    );
    const edited = structuredClone(h.doc());
    const block = edited.structured!.working!.content.blocks[0];
    if (block.kind === 'heading') block.text = '准备期间最新人工文字 😀';
    edited.structured!.revision++;
    edited.structured!.updatedAt++;
    await h.writeDoc(edited);
    const next = await h.controller.accept(plan),
      durable = await h.durable(),
      resources = await h.storage.resourcesFor(h.read());
    return {
      before,
      edited,
      plan,
      next,
      durable,
      resources: await Promise.all(
        resources.map(async (resource) => ({
          id: resource.id,
          hash: resource.byteVersion,
          actual: [
            ...new Uint8Array(
              await crypto.subtle.digest(
                'SHA-256',
                await resource.bytes.arrayBuffer(),
              ),
            ),
          ]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join(''),
        })),
      ),
      other: h.read().imported.find((doc) => doc.id === 'ordinary'),
    };
  });
  expect(value.plan.sameVersion).toBe(false);
  expect(value.plan.source.sourceId).toBe('source-1');
  expect(value.next.structured!.saved!.content).toEqual(
    value.edited.structured!.saved!.content,
  );
  expect(value.next.structured!.working!.content).toEqual(
    value.edited.structured!.working!.content,
  );
  expect(value.next.structured!.savedAt).toBe(value.edited.structured!.savedAt);
  expect(value.next.structured!.updatedAt).toBe(
    value.edited.structured!.updatedAt,
  );
  expect(value.next.structuredView).toEqual(value.before.structuredView);
  expect(value.next.recognition!.accepted).toEqual(
    value.before.recognition!.accepted,
  );
  expect(value.next.recognition!.history![0]).toEqual({
    task: value.before.recognition!.task,
    candidates: value.before.recognition!.candidates,
    options: value.before.recognition!.options,
  });
  expect(value.next.recognition!.task).toBeUndefined();
  expect(value.next.recognition!.candidates).toBeUndefined();
  expect(value.next.recognition!.options).toEqual({});
  expect(value.next.recognition!.spec).toMatchObject({
    source: value.plan.source,
    pageCount: 1,
    selectedPages: [0],
  });
  expect(value.next.structured!.saved!.sources).toHaveLength(3);
  expect(value.next.structured!.working!.sources).toHaveLength(3);
  expect(
    value.next.structured!.saved!.sources.find(
      (source) => source.sourceId === 'source-other',
    ),
  ).toEqual(
    value.before.structured!.saved!.sources.find(
      (source) => source.sourceId === 'source-other',
    ),
  );
  expect(value.resources).toHaveLength(4);
  for (const resource of value.resources)
    expect(resource.actual).toBe(resource.hash);
  expect(value.other!.draft).toBe('唯一人工草稿');
  expect(
    value.durable.imported.find((doc) => doc.id === value.next.id),
  ).toEqual(value.next);
});

test('structured originals without recognition learn real page counts and add metadata without manufacturing a working draft', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      initial = structuredClone(h.doc());
    delete initial.recognition;
    initial.structured!.working = null;
    await h.writeDoc(initial);
    const file = await h.image('No recognition record'),
      plan = await h.controller.prepare(initial.id, 'source-1', file);
    const next = await h.controller.accept(plan),
      resources = await h.storage.resourcesFor(h.read());
    return {
      initial,
      plan,
      next,
      resources: resources.length,
      durable: await h.durable(),
    };
  });
  expect(value.plan.previousPageCount).toBeUndefined();
  expect(value.plan.pageCount).toBe(1);
  expect(value.next.recognition).toBeUndefined();
  expect(value.next.structured!.working).toBeNull();
  expect(value.next.structured!.saved!.content).toEqual(
    value.initial.structured!.saved!.content,
  );
  expect(value.next.sourceLinks![0].pageCount).toBe(1);
  expect(value.resources).toBe(4);
  expect(
    value.durable.imported.find((doc) => doc.id === value.next.id),
  ).toEqual(value.next);
});

test('legacy accepted provenance without a cached task survives a new source byte version', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      initial = structuredClone(h.doc());
    delete initial.recognition!.task;
    delete initial.recognition!.candidates;
    const resources = await h.storage.resourcesFor(h.read()),
      original = resources.find(
        (resource) => resource.id === 'original-image',
      )!;
    const alias = { ...original, id: 'legacy-original-alias' };
    initial.structured!.working!.sources[0].resourceId = alias.id;
    initial.structured!.working!.resourceIds =
      initial.structured!.working!.resourceIds.map((id) =>
        id === original.id ? alias.id : id,
      );
    await h.write(
      {
        ...h.read(),
        imported: h
          .read()
          .imported.map((doc) => (doc.id === initial.id ? initial : doc)),
      },
      [alias],
    );
    const plan = await h.controller.prepare(
      initial.id,
      'source-1',
      await h.image('Legacy accepted origin retained'),
    );
    const next = await h.controller.accept(plan);
    const restored = await h.backup.readCompleteLibraryBackup(
      await h.backup.createCompleteLibraryBackup(
        h.read(),
        await h.storage.resourcesFor(h.read()),
      ),
    );
    return {
      initial,
      next,
      restored: restored.snapshot.imported.find((doc) => doc.id === initial.id),
    };
  });
  expect(value.next.recognition!.accepted).toEqual(
    value.initial.recognition!.accepted,
  );
  expect(value.next.recognition!.history).toEqual([]);
  expect(value.next.recognition!.task).toBeUndefined();
  expect(value.next.structured!.working!.sources[0].resourceId).toBe(
    'legacy-original-alias',
  );
  expect(value.next.structured!.working!.content).toEqual(
    value.initial.structured!.working!.content,
  );
  expect(value.restored!.recognition!.accepted).toEqual(
    value.initial.recognition!.accepted,
  );
});

test('locked and running targets, forged plans, stale source metadata and cancellations cannot mutate human work', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      id = h.doc().id,
      errors: string[] = [];
    const attempt = async (work: () => Promise<unknown>) => {
      try {
        await work();
        errors.push('unexpected-success');
      } catch (error) {
        errors.push((error as Error).message);
      }
    };
    const file = await h.image('Guarded version'),
      plan = await h.controller.prepare(id, 'source-1', file);
    await attempt(() => h.controller.accept(structuredClone(plan)));
    await h.writeDoc({ ...h.doc(), locked: true });
    const locked = structuredClone(h.doc());
    await attempt(() => h.controller.accept(plan));
    const afterLocked = structuredClone(h.doc());
    await h.writeDoc({
      ...h.doc(),
      locked: false,
      recognition: {
        ...h.doc().recognition!,
        task: {
          ...h.doc().recognition!.task!,
          state: 'running',
          runId: 'fixture-run',
        },
      },
    });
    const running = structuredClone(h.doc());
    await attempt(() => h.controller.accept(plan));
    const afterRunning = structuredClone(h.doc());
    await h.writeDoc({
      ...h.doc(),
      recognition: {
        ...h.doc().recognition!,
        task: {
          ...h.doc().recognition!.task!,
          state: 'completed',
          runId: null,
        },
      },
    });
    const fresh = await h.controller.prepare(id, 'source-1', file);
    await h.controller.observe(id, 'source-1', { status: 'missing' });
    const stale = structuredClone(h.doc());
    await attempt(() => h.controller.accept(fresh));
    const afterStale = structuredClone(h.doc());
    const cancelled = new AbortController();
    const cancelPlan = await h.controller.prepare(
      id,
      'source-1',
      file,
      undefined,
      cancelled.signal,
    );
    cancelled.abort();
    await attempt(() => h.controller.accept(cancelPlan));
    await attempt(() =>
      h.controller.prepare(id, 'source-1', file, undefined, cancelled.signal),
    );
    await attempt(() =>
      h.controller.prepare(
        id,
        'source-1',
        new File(['bad'], '坏.png', { type: 'image/png' }),
      ),
    );
    await attempt(() =>
      h.controller.prepare(id, 'source-1', file, 'relative.png'),
    );
    const oldLink = structuredClone(h.doc().sourceLinks![0]);
    await h.controller.accept(
      await h.controller.prepare(
        id,
        'source-1',
        h.originalFile(),
        'D:\\changed-locator.png',
      ),
    );
    const relinked = structuredClone(h.doc());
    await attempt(() =>
      h.controller.observe(id, 'source-1', {
        status: 'missing',
        expectedLink: oldLink,
      }),
    );
    return {
      errors,
      locked,
      afterLocked,
      running,
      afterRunning,
      stale,
      afterStale,
      relinked,
      after: h.doc(),
      durable: await h.durable(),
    };
  });
  expect(value.errors.slice(0, 4)).toEqual([
    'invalid-external-source-plan',
    'external-source-target-locked',
    'recognition-engine-busy',
    'external-source-plan-stale',
  ]);
  expect(value.errors[4]).toContain('aborted');
  expect(value.errors[5]).toContain('aborted');
  expect(value.errors.slice(6)).toEqual([
    'original-source-format-unsupported',
    'invalid-library-source-path',
    'external-source-plan-stale',
  ]);
  expect(value.afterLocked).toEqual(value.locked);
  expect(value.afterRunning).toEqual(value.running);
  expect(value.afterStale).toEqual(value.stale);
  expect(value.after).toEqual(value.relinked);
  expect(
    value.durable.imported.find((doc) => doc.id === value.relinked.id),
  ).toEqual(value.relinked);
});

test('actual resource-metadata transaction failure and cross-window CAS preserve every prior row and byte before publication', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      before = structuredClone(h.doc()),
      rawBefore = await h.raw();
    const plan = await h.controller.prepare(
      before.id,
      'source-1',
      await h.image('Transaction should roll back'),
    );
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is kept by apply.
    const put = IDBObjectStore.prototype.put;
    let aborted = 0,
      error = '';
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'metadata') {
        aborted++;
        this.transaction.abort();
      }
      return request;
    };
    try {
      await h.controller.accept(plan);
    } catch (failure) {
      error = (failure as Error).message;
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    const afterAbort = structuredClone(h.doc()),
      rawAfterAbort = await h.raw(),
      publications = h.publishes();
    const foreign = h.reader();
    const remote = await foreign.load();
    await foreign.save({ ...remote, activeId: 'ordinary' });
    foreign.close();
    let conflict = '';
    try {
      await h.controller.accept(plan);
    } catch (failure) {
      conflict = (failure as Error).message;
    }
    return {
      before,
      afterAbort,
      after: h.doc(),
      rawBefore,
      rawAfterAbort,
      aborted,
      error,
      conflict,
      publications,
      afterPublications: h.publishes(),
      durable: await h.durable(),
    };
  });
  expect(value.error).not.toBe('');
  expect(value.aborted).toBe(1);
  expect(value.conflict).toBe('library-changed-in-another-window');
  expect(value.rawAfterAbort).toEqual(value.rawBefore);
  expect(value.afterAbort).toEqual(value.before);
  expect(value.after).toEqual(value.before);
  expect(value.publications).toBe(0);
  expect(value.afterPublications).toBe(0);
  expect(
    value.durable.imported.find((doc) => doc.id === value.before.id),
  ).toEqual(value.before);
});

test('save cancellation before writing and after delete-resource-metadata requests rolls back the actual transaction and caches', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      rawBefore = await h.raw(),
      before = structuredClone(h.read());
    const cancelled = new AbortController();
    cancelled.abort();
    let beforeError = '';
    try {
      await h.storage.saveWithResources({ imported: [] }, [], cancelled.signal);
    } catch (error) {
      beforeError = (error as Error).name;
    }
    const file = await h.image('Aborted resource write'),
      hash = [
        ...new Uint8Array(
          await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
        ),
      ]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
    const resource: DraftResource = {
      id: 'aborted-resource',
      role: 'original',
      mediaType: 'image/png',
      byteVersion: hash,
      bytes: file,
    };
    const next: ReaderSnapshot = structuredClone(before);
    next.imported = next.imported.filter((doc) => doc.id !== 'ordinary');
    for (const draft of [
      next.imported[0].structured!.saved,
      next.imported[0].structured!.working,
    ])
      if (draft) {
        draft.sources.push({
          sourceId: 'abort-source',
          byteVersion: hash,
          byteLength: file.size,
          resourceId: resource.id,
        });
        draft.resourceIds.push(resource.id);
      }
    const inTransaction = new AbortController();
    // oxlint-disable-next-line typescript/unbound-method -- Native receiver is kept by apply.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.name === 'metadata') inTransaction.abort();
      return request;
    };
    let duringError = '';
    try {
      await h.storage.saveWithResources(next, [resource], inTransaction.signal);
    } catch (error) {
      duringError = (error as Error).name;
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    const rawAfter = await h.raw(),
      durable = await h.durable();
    await h.storage.save(before);
    return {
      rawBefore,
      rawAfter,
      beforeError,
      duringError,
      before,
      durable,
      afterRetry: await h.durable(),
    };
  });
  expect(value.beforeError).toBe('AbortError');
  expect(value.duringError).toBe('AbortError');
  expect(value.rawAfter).toEqual(value.rawBefore);
  for (const snapshot of [value.durable, value.afterRetry])
    expect(snapshot.imported).toEqual(value.before.imported);
});

test('v3 retains all byte versions and history, remaps material identities and restores external locators as unchecked; old fieldless data remains valid', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      old = structuredClone(h.doc());
    const legacy = await h.backup.readCompleteLibraryBackup(
      await h.backup.createCompleteLibraryBackup(
        h.read(),
        await h.storage.resourcesFor(h.read()),
      ),
    );
    const plan = await h.controller.prepare(
      old.id,
      'source-1',
      await h.image('Portable latest source'),
      'D:\\原机器\\外部原件.png',
    );
    await h.controller.accept(plan);
    const before = structuredClone(h.doc()),
      resources = await h.storage.resourcesFor(h.read()),
      text = await h.backup.createCompleteLibraryBackup(h.read(), resources),
      decoded = await h.backup.readCompleteLibraryBackup(text);
    let n = 0;
    const merged = h.backup.mergeLibraryBackup(
      {
        imported: [
          {
            id: old.id,
            name: '冲突.md',
            content: '既有',
            draft: '保留稿',
            origin: '本地导入',
            addedAt: 1,
          },
        ],
      },
      decoded.snapshot,
      () => 'restored-' + ++n,
    );
    const target = h.reader(h.databaseName + '-restored');
    await target.load();
    await target.saveWithResources(merged, decoded.resources);
    target.close();
    const reopened = h.reader(h.databaseName + '-restored'),
      restored = await reopened.load(),
      assets = await reopened.resourcesFor(restored);
    reopened.close();
    return {
      old,
      legacy: legacy.snapshot.imported.find((doc) => doc.structured),
      before,
      version: JSON.parse(text).version,
      restored,
      doc: restored.imported.find((doc) => doc.structured)!,
      hashes: assets.map((resource) => resource.byteVersion),
      sourceHashes: resources.map((resource) => resource.byteVersion),
    };
  });
  expect(value.legacy).toEqual(value.old);
  expect(value.version).toBe(3);
  expect(value.doc.id).not.toBe(value.before.id);
  expect(value.doc.sourceLinks![0]).toMatchObject({
    path: 'D:\\原机器\\外部原件.png',
    status: 'unchecked',
    version: value.before.sourceLinks![0].version,
  });
  expect(value.doc.sourceLinks![0].checkedAt).toBeUndefined();
  expect(value.doc.sourceLinks![0].observedVersion).toBeUndefined();
  expect(value.doc.structured!.working!.content).toEqual({
    ...value.before.structured!.working!.content,
    materialId: value.doc.id,
  });
  expect(value.doc.recognition!.history![0].task.spec.materialId).toBe(
    value.doc.id,
  );
  expect(value.doc.recognition!.accepted[0].materialId).toBe(value.doc.id);
  expect(value.doc.structuredView).toEqual({
    ...value.before.structuredView,
    materialId: value.doc.id,
  });
  expect(value.hashes).toEqual(value.sourceHashes);
  expect(
    value.restored.imported.find((doc) => doc.id === value.before.id)!.draft,
  ).toBe('保留稿');
});

test('eight recognition versions, eight source versions and newly added storage capacity reject without discarding retained evidence', async ({
  page,
}) => {
  test.setTimeout(120000);
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      id = h.doc().id,
      errors: string[] = [];
    const attempt = async (work: () => Promise<unknown>) => {
      try {
        await work();
        errors.push('unexpected-success');
      } catch (error) {
        errors.push((error as Error).message);
      }
    };
    const recognition = h.doc().recognition!,
      store = h.store();
    for (let index = 1; index < 8; index++)
      await store.newVersion(
        'task-' + index,
        recognition.spec,
        recognition.options,
        index + 2,
      );
    const atRecognitionLimit = structuredClone(h.doc());
    await attempt(async () =>
      h.controller.prepare(
        id,
        'source-1',
        await h.image('Ninth recognition version'),
      ),
    );
    const afterRecognitionLimit = structuredClone(h.doc());
    await h.writeDoc({ ...h.doc(), recognition: undefined });
    for (let index = 1; index < 8; index++)
      await h.controller.accept(
        await h.controller.prepare(
          id,
          'source-1',
          await h.image('Retained source version ' + index),
        ),
      );
    const atSourceLimit = structuredClone(h.doc());
    await attempt(async () =>
      h.controller.prepare(
        id,
        'source-1',
        await h.image('Ninth source version'),
      ),
    );
    const afterSourceLimit = structuredClone(h.doc());
    await attempt(() =>
      h.controller.prepare(
        id,
        'source-other',
        new File([new Uint8Array(32 * 1024 * 1024 + 1)], 'too-large.png', {
          type: 'image/png',
        }),
      ),
    );
    const plan = await h.controller.prepare(
      id,
      'source-other',
      await h.image('Capacity must be rechecked on accept'),
    );
    const raw = await h.raw(),
      existingBytes = raw.resources.reduce(
        (sum, resource) => sum + resource.size,
        0,
      ),
      fill = new Blob([new Uint8Array(64 * 1024 * 1024 - existingBytes)]);
    const fillHash = [
      ...new Uint8Array(
        await crypto.subtle.digest('SHA-256', await fill.arrayBuffer()),
      ),
    ]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    const fillResource: DraftResource = {
      id: 'new-capacity-owner',
      role: 'owned',
      mediaType: 'image/png',
      byteVersion: fillHash,
      bytes: fill,
    };
    const filled = structuredClone(h.read());
    filled.imported.push({
      id: 'capacity-document',
      name: '新增容量占用',
      content: '',
      origin: '本地导入',
      addedAt: 1,
      structured: {
        schema: 1,
        id: 'capacity-draft',
        materialId: 'capacity-document',
        revision: 1,
        saved: {
          content: { schema: 1, materialId: 'capacity-document', blocks: [] },
          sources: [],
          resourceIds: [fillResource.id],
        },
        working: null,
        savedAt: 1,
        updatedAt: 1,
      },
    });
    await h.write(filled, [fillResource]);
    const beforeCapacity = await h.raw();
    await attempt(() => h.controller.accept(plan));
    return {
      errors,
      atRecognitionLimit,
      afterRecognitionLimit,
      atSourceLimit,
      afterSourceLimit,
      beforeCapacity,
      afterCapacity: await h.raw(),
      after: h.doc(),
    };
  });
  expect(value.errors).toEqual([
    'recognition-version-budget',
    'library-source-version-budget',
    'library-original-budget',
    'library-resource-budget',
  ]);
  expect(value.afterRecognitionLimit).toEqual(value.atRecognitionLimit);
  expect(value.afterSourceLimit).toEqual(value.atSourceLimit);
  expect(value.afterCapacity).toEqual(value.beforeCapacity);
  expect(
    value.after.structured!.saved!.sources.filter(
      (source) => source.sourceId === 'source-1',
    ),
  ).toHaveLength(8);
});

test('strict link, registry and historical source validation rejects malformed metadata and unavailable byte origins', async ({
  page,
}) => {
  const value = await page.evaluate(async () => {
    const h = (window as unknown as HarnessWindow).externalSources,
      id = h.doc().id;
    await h.controller.accept(
      await h.controller.prepare(
        id,
        'source-1',
        h.originalFile(),
        'D:\\资料\\原件.png',
      ),
    );
    const original = structuredClone(h.doc()),
      errors: string[] = [];
    for (const mutate of [
      (doc: typeof original) => {
        doc.sourceLinks!.push(structuredClone(doc.sourceLinks![0]));
      },
      (doc: typeof original) => {
        doc.sourceLinks![0].version.byteVersion = 'a'.repeat(64);
      },
      (doc: typeof original) => {
        doc.sourceLinks![0].path = 'relative.png';
      },
      (doc: typeof original) => {
        doc.sourceLinks![0].observedVersion!.sourceId = 'source-other';
      },
      (doc: typeof original) => {
        Object.assign(doc.sourceLinks![0], { secretField: 'unknown' });
      },
      (doc: typeof original) => {
        const source = doc.recognition!.spec.source;
        doc.recognition!.spec.source = {
          ...source,
          byteVersion: 'a'.repeat(64),
        };
        doc.recognition!.task!.spec.source = {
          ...source,
          byteVersion: 'a'.repeat(64),
        };
        doc.recognition!.candidates = [];
        doc.recognition!.task!.pages = [
          {
            pageIndex: 0,
            state: 'pending',
            attempts: 0,
            resultId: null,
            errorCode: null,
          },
        ];
        doc.recognition!.task!.state = 'ready';
      },
    ]) {
      const next = structuredClone(original);
      mutate(next);
      try {
        await h.writeDoc(next);
        errors.push('unexpected-success');
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    return { original, after: h.doc(), errors, durable: await h.durable() };
  });
  expect(value.errors).toEqual([
    'invalid-library-source-link',
    'invalid-library-source-link',
    'invalid-library-source-path',
    'invalid-library-source-observation',
    'invalid-library-recognition-fields',
    'recognition-source-not-retained',
  ]);
  expect(value.after).toEqual(value.original);
  expect(
    value.durable.imported.find((doc) => doc.id === value.original.id),
  ).toEqual(value.original);
});
