import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
const url = (file: string) => '/@fs/' + resolve(file).replace(/\\/g, '/');
test('complete differences retain nested tables, formula, image links and ordered inventory; machine-local IDs and ambiguous regions cannot cross-match', async ({
  page,
}) => {
  await page.goto('/');
  const result = await page.evaluate(
    async (modules) => {
      const { compareStructuredVersions } = (await import(
          /* @vite-ignore */ modules.diff
        )) as typeof import('../lib/structured-version-diff'),
        { structuredSample } = (await import(
          /* @vite-ignore */ modules.fixture
        )) as typeof import('./support/structured-draft-fixture');
      const snapshot = structuredSample('a'.repeat(64), 10),
        other = structuredClone(snapshot);
      const table = other.content.blocks[1];
      if (table.kind === 'table') {
        table.cells[0].rowSpan = 1;
        table.cells[0].blocks[0] = {
          ...table.cells[0].blocks[0],
          kind: 'paragraph',
          text: 'changed merged cell',
        };
      }
      const image = other.content.blocks[2];
      if (image.kind === 'image') image.resourceId = 'other-image';
      other.content.blocks.splice(1, 0, {
        id: 'new',
        kind: 'formula',
        latex: 'x^2',
        display: true,
        sources: [],
        provenance: 'manual',
        review: 'reviewed',
      });
      const version = (key: string, snapshot: typeof other) => ({
        key,
        label: key,
        snapshot,
        unavailablePages: [],
      });
      const human = compareStructuredVersions(
        version('saved', snapshot),
        version('working', other),
        [],
      );
      const shifted = structuredClone(snapshot);
      shifted.content.blocks.unshift({
        id: 'insert',
        kind: 'paragraph',
        text: 'first',
        sources: [],
        provenance: 'manual',
        review: 'reviewed',
      });
      const insertion = compareStructuredVersions(
        version('old', snapshot),
        version('new', shifted),
        [],
      );
      const moved = structuredClone(snapshot);
      moved.content.blocks.reverse();
      const moves = compareStructuredVersions(
        version('old', snapshot),
        version('new', moved),
        [],
      );
      const sourceChanged = structuredClone(snapshot);
      for (const block of sourceChanged.content.blocks)
        block.sources.forEach(
          (source) => (source.byteVersion = 'b'.repeat(64)),
        );
      const machine = compareStructuredVersions(
        { ...version('runA', snapshot), pages: [] },
        { ...version('runB', sourceChanged), pages: [] },
        [],
      );
      const duplicate = structuredClone(snapshot);
      for (const block of duplicate.content.blocks)
        block.id = 'other-' + block.id;
      duplicate.content.blocks[0].sources = structuredClone(
        snapshot.content.blocks[0].sources,
      );
      const duplicated = structuredClone(snapshot);
      duplicated.content.blocks.push({
        ...structuredClone(duplicated.content.blocks[0]),
        id: 'duplicate-region',
      });
      duplicate.content.blocks.push({
        ...structuredClone(duplicate.content.blocks[0]),
        id: 'new-duplicate-region',
      });
      const ambiguous = compareStructuredVersions(
        { ...version('runA', duplicated), pages: [] },
        { ...version('runB', duplicate), pages: [] },
        [],
      );
      return { human, insertion, moves, machine, ambiguous };
    },
    {
      diff: url('lib/structured-version-diff.ts'),
      fixture: url('tests/support/structured-draft-fixture.ts'),
    },
  );
  expect(
    result.human.find((value) => value.after?.kind === 'table')!.fields,
  ).toContain('cells');
  expect(
    result.human.find((value) => value.after?.kind === 'image')!.fields,
  ).toContain('resourceId');
  expect(
    result.human.find((value) => value.after?.kind === 'formula')!.kind,
  ).toBe('added');
  expect(
    result.insertion.filter((value) => value.kind === 'moved'),
  ).toHaveLength(0);
  expect(result.moves.filter((value) => value.kind === 'moved')).toHaveLength(
    2,
  );
  expect(result.machine.filter((value) => value.matchedBy)).toHaveLength(0);
  expect(result.machine.filter((value) => value.kind === 'added')).toHaveLength(
    3,
  );
  expect(
    result.machine.filter((value) => value.kind === 'removed'),
  ).toHaveLength(3);
  expect(
    result.ambiguous.filter(
      (value) => value.matchedBy && value.after?.kind === 'heading',
    ),
  ).toHaveLength(0);
});
test('large complete versions include every changed object and accepted raw failed pages rather than truncated prefixes', async ({
  page,
}) => {
  await page.goto('/');
  const result = await page.evaluate(
    async (modules) => {
      const { compareStructuredVersions, structuredVersions } = (await import(
          /* @vite-ignore */ modules.diff
        )) as typeof import('../lib/structured-version-diff'),
        { mainLibraryFixture } = (await import(
          /* @vite-ignore */ modules.fixture
        )) as typeof import('./support/main-library-fixture');
      const { snapshot } = await mainLibraryFixture(),
        doc = snapshot.imported[0],
        before = structuredClone(doc.structured!.saved!),
        after = structuredClone(before);
      before.content.blocks = [];
      after.content.blocks = [];
      for (let index = 0; index < 10000; index++) {
        const block = {
          id: 'b' + index,
          kind: 'paragraph' as const,
          text: 'old ' + index,
          sources: [],
          provenance: 'manual' as const,
          review: 'reviewed' as const,
        };
        before.content.blocks.push(block);
        after.content.blocks.push({ ...block, text: 'new ' + index });
      }
      const differences = compareStructuredVersions(
        { key: 'a', label: 'a', snapshot: before, unavailablePages: [] },
        { key: 'b', label: 'b', snapshot: after, unavailablePages: [] },
        [],
      );
      doc.structured!.saved!.sources.push({
        ...doc.structured!.saved!.sources[0],
        sourceId: 'separate-logical-source',
      });
      const accepted = structuredVersions(doc, doc.structured!.working!).find(
        (value) => value.key === 'accepted',
      )!;
      return {
        count: differences.length,
        last: differences.at(-1)?.after,
        accepted: accepted.pages,
        unavailable: accepted.unavailablePages,
        labels: structuredVersions(doc, doc.structured!.working!).map(
          (value) => value.key,
        ),
      };
    },
    {
      diff: url('lib/structured-version-diff.ts'),
      fixture: url('tests/support/main-library-fixture.ts'),
    },
  );
  expect(result.count).toBe(10000);
  expect(result.last).toMatchObject({ id: 'b9999', text: 'new 9999' });
  expect(result.accepted![0].diagnostics[0].code).toBe(
    'fixture-preserved-warning',
  );
  expect(result.unavailable).toEqual([0]);
  expect(result.labels).toContain('saved');
  expect(
    result.labels.filter((key) => key.startsWith('original:')),
  ).toHaveLength(2);
  expect(new Set(result.labels).size).toBe(result.labels.length);
});
