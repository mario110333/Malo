import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import type { OutputCapabilities, OutputCommit, OutputContext, OutputRequests, OutputOperation } from '../lib/native-output-contract';

declare global {
  interface Window {
    csvHost: { formats: OutputCapabilities['formats']; outcome: NonNullable<OutputCommit['outcome']>; code: string | null;
      requests: ({operation: OutputOperation} & Record<string, unknown>)[]; chunks: number[][] };
  }
}

test('native CSV UI keeps results after unsupported host, cancellation and rejection, then exposes recovery paths without a repeated write', async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.addInitScript(() => {
    const listeners = new Set<(event: {data:unknown}) => void>();
    const state: Window['csvHost'] = { formats: ['docx', 'epub'], outcome: 'not-committed', code: 'cancelled', requests: [], chunks: [] };
    window.csvHost = state;
    let context: OutputContext, offset = 0;
    const webview = {
      addEventListener: (_type:string, callback:(event:{data:unknown})=>void) => listeners.add(callback),
      removeEventListener: (_type:string, callback:(event:{data:unknown})=>void) => listeners.delete(callback),
      postMessage(wire:string) {
        const request = JSON.parse(wire.slice(7)); state.requests.push(request);
        const reply = (result:unknown) => queueMicrotask(() => listeners.forEach(callback => callback({data:{type:'output-result',protocol:1,requestId:request.requestId,
          operation:request.operation,hostSessionId:'ui-csv-host',ok:true,result}})));
        if(request.operation==='capabilities')reply({protocol:1,hostSessionId:'ui-csv-host',formats:state.formats,
          operations:['capabilities','begin','write','seal','commit','status','cancel','release'],maxChunkBytes:262144,maxArtifactBytes:33554432,maxTotalBytes:67108864,maxItems:4,maxTasks:64});
        if(request.operation==='begin'){context=(request as OutputRequests['begin']).context;offset=0;reply({uploadToken:'csv-ui-upload',context,nextOffset:0});}
        if(request.operation==='write'){
          const bytes=Array.from(atob(request.base64),(character:string)=>character.charCodeAt(0));state.chunks.push(bytes);offset+=bytes.length;
          reply({uploadToken:'csv-ui-upload',nextOffset:offset});
        }
        if(request.operation==='seal')reply({artifactId:'csv-ui-artifact',context,format:'csv',byteLength:context.byteLength,byteVersion:context.byteVersion});
        if(request.operation==='commit')reply({artifactId:request.artifactId,snapshotKey:request.snapshotKey,commitKey:request.commitKey,
          byteLength:context.byteLength,byteVersion:context.byteVersion,phase:'terminal',outcome:state.outcome,code:state.code,
          outputPath:state.outcome==='not-committed'?null:'D:/输出/已核对提取结果.csv',recoveryPath:state.outcome==='committed-with-recovery'?'D:/输出/原目标恢复副本.csv':null});
        if(request.operation==='cancel')reply({taskId:request.taskId,epoch:request.epoch,cancelled:true});
        if(request.operation==='release')reply({artifactId:request.artifactId,released:true});
      },
    };
    Object.assign(window,{chrome:{webview}});
  });
  let downloads=0;page.on('download',()=>downloads++);
  await page.goto('/@fs/'+resolve('tests/selection-ai-question-fixture.html').replaceAll('\\','/')+'?nativeCsv=1');
  await page.getByRole('button',{name:'打开资料问答',exact:true}).click();
  await page.locator('.selection-ai-question-panel').getByRole('button',{name:'提取字段与表格',exact:true}).click();
  const data=page.locator('.selection-ai-data-panel'),save=data.getByRole('button',{name:'导出已核对 CSV',exact:true});
  await data.getByLabel('提取哪些字段或表格',{exact:true}).fill('编号、月费用和错值');
  await data.getByRole('button',{name:'发送片段并提取',exact:true}).click();
  const choice=data.locator('.ai-data-card').filter({has:page.getByRole('heading',{name:'编号',exact:true})}).getByRole('radio');
  await choice.check();
  await data.getByRole('radio',{name:/^120\s*元/u}).check();
  await expect(data.getByRole('radio',{name:/^12\s*元/u})).toBeDisabled();
  const copy=async()=>{
    await data.getByRole('button',{name:'复制已核对 CSV'}).click();
    await data.getByRole('button',{name:'保存已核对笔记'}).click();
    await expect(data).toContainText('已保存核对笔记');
    return page.evaluate(()=>({csv:window.evidenceFixture.copied.at(-1)!,note:window.evidenceFixture.notes.at(-1)!}));
  };
  const selected=await copy();
  expect(selected.csv).toContain('"120"');expect(selected.csv).not.toMatch(/"150"|"12"|错值/u);
  expect(selected.note).toContain('120 元/月');expect(selected.note).not.toMatch(/150|错值/u);
  await save.click();
  await expect(data).toContainText('当前宿主尚不支持 CSV 文件保存');
  expect(await page.evaluate(()=>window.csvHost.requests.map(item=>item.operation))).toEqual(['capabilities']);await expect(choice).toBeChecked();
  await page.evaluate(()=>{window.csvHost.formats=['csv'];});await save.click();
  await expect(data).toContainText('已取消 CSV 保存');await expect(choice).toBeChecked();await expect(save).toBeEnabled();
  await page.evaluate(()=>{window.csvHost.code='output-target-in-use';});await save.click();
  await expect(data).toContainText('CSV 未写入目标');await expect(choice).toBeChecked();await expect(save).toBeEnabled();
  await page.evaluate(()=>{window.csvHost.outcome='committed';window.csvHost.code=null;});await save.click();
  await expect(data).toContainText('CSV 文件已保存');await expect(choice).toBeChecked();
  await data.getByRole('button',{name:'完整复核记录'}).click();
  const review=await copy();
  expect(review.csv).toContain('"150"');expect(review.csv).not.toMatch(/"12"|错值/u);
  expect(review.note).toContain('150 元/月');expect(review.note).not.toContain('错值');
  await page.evaluate(()=>{window.csvHost.outcome='committed-with-recovery';});await save.click();
  await expect(data).toContainText('CSV 保存需要核对');await expect(save).toBeDisabled();
  await page.setViewportSize({width:480,height:400});
  for(const text of ['CSV 保存需要核对','D:/输出/已核对提取结果.csv','D:/输出/原目标恢复副本.csv'])await expect(data.locator('.ai-footer output').filter({hasText:text})).toBeInViewport({ratio:1});
  await page.screenshot({path:resolve(process.env.MALO_AI_UI_EVIDENCE_DIR??'output/2026-11-13-selection-ai-evidence','extraction-csv-native-review-480.png')});
  await data.getByRole('button',{name:'关闭 AI 结果',exact:true}).click();
  await page.getByRole('button',{name:'打开资料问答',exact:true}).click();await expect(save).toBeDisabled();
  expect(await page.evaluate(()=>window.csvHost.requests.filter(item=>item.operation==='commit').length)).toBe(4);
  const bytes=await page.evaluate(()=>window.csvHost.chunks[0]);expect(bytes.slice(0,3)).toEqual([239,187,191]);
  const uploads=await page.evaluate(()=>window.csvHost.chunks);
  expect(uploads.map(value=>Buffer.from(value).toString('utf8'))).toEqual([selected.csv,selected.csv,selected.csv,review.csv]);
  expect(new TextDecoder().decode(new Uint8Array(bytes))).toContain('合同');expect(downloads).toBe(0);
});
