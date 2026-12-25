import {test,expect} from '@playwright/test';
import {renderDocument} from '../lib/markdown';
test('selection metadata respects repeated words, formatted links, entities and normalized offsets',()=>{
 const source='# Title\r\n\r\n[**words**](https://example.com/words) words &amp; 中文 😀.\r\n\r\nwords';
 const normal=source.replaceAll('\r\n','\n');const html=renderDocument(source,undefined,true).html;
 const froms=[...html.matchAll(/data-source-from="(\d+)"/g)].map(match=>Number(match[1]));
 expect(froms).toContain(normal.indexOf('words'));
 expect(froms).toContain(normal.indexOf(' words &amp;'));
 expect(froms).toContain(normal.lastIndexOf('words'));
 expect(froms).not.toContain(normal.indexOf('/words')+1);
 expect(html).toContain('data-source-offsets=');
 expect(renderDocument(source).html).not.toContain('data-source-from');
});
test('large source preview retains line mappings without per-text metadata',()=>{
 const html=renderDocument('# Large\n\n'+'words '.repeat(70000),undefined,true).html;
 expect(html).toContain('data-source-line');expect(html).not.toContain('data-source-from');
});
