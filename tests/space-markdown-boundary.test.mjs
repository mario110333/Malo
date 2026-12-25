import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaceModule } from './space-index.modules.mjs';

const { parseVisualMarkdown, serializeVisualMarkdown, visualSchema } =
  await import(spaceModule('visual-markdown'));

function capture(doc, initial) {
  const offsets = [];
  const text = serializeVisualMarkdown(doc, initial, (i, pos) => {
    assert.equal(i, offsets.length);
    offsets.push(pos);
  });
  return { text, offsets };
}

test('resuming a visual draft keeps untouched bytes and source offsets after edits', () => {
  const before =
    '---\r\ntitle: 说明\r\n---\r\n\r\n# 原稿\r\n\r\n正文 🌘\r\n\r\n$$x^2$$\r\n';
  const initial = parseVisualMarkdown(before);
  assert.equal(capture(initial.doc, initial).text, before);
  const nodes = initial.doc.content.content.map((node) =>
    node.type.name === 'heading'
      ? node.type.create(node.attrs, visualSchema.text('整理后的标题'))
      : node,
  );
  const expected = before.replace('原稿', '整理后的标题');
  const result = capture(visualSchema.nodes.doc.create(null, nodes), initial);
  assert.equal(result.text, expected);
  assert.deepEqual(result.offsets, [
    0, // YAML front matter
    expected.indexOf('# 整理') - 2, // CRLF between front matter and title
    expected.indexOf('# 整理'),
    expected.indexOf('正文'),
    expected.indexOf('$$'),
  ]);
});

test('block offsets use the whole trailing boundary, even across empty preserved blocks', () => {
  const base = parseVisualMarkdown('a\n\nb');
  const endings = [
    '',
    'a',
    ' ',
    '\n',
    '\r',
    '\r\n',
    '\n\t ',
    '\n\t \r',
    '\n\u00a0\n',
    '🌘\r\r',
  ];
  for (const newline of ['\n', '\r\n', '\r']) {
    for (const prefix of endings) {
      for (const end of endings) {
        const blocks = [end, '', '\t', '\n', '', end, '完'];
        const nodes = blocks.map((source) =>
          visualSchema.nodes.preserved_block.create({ source }),
        );
        const doc = visualSchema.nodes.doc.create(null, nodes);
        const offsets = [];
        let text = prefix;
        for (const [i, raw] of blocks.entries()) {
          if (i && text && !/(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)$/.test(text))
            text += newline.repeat(2);
          offsets.push(text.length);
          text += raw;
        }
        assert.deepEqual(capture(doc, { ...base, prefix, newline }), {
          text,
          offsets,
        });
      }
    }
  }
});
