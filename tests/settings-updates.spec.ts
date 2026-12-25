import { clickAction } from './support/actions';
import { test, expect, type Page } from '@playwright/test';
import { THEMES } from '../lib/themes';
import { readFileSync } from 'node:fs';
const {version} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8'));
async function setup(page: Page, theme = 'light') {
 await page.addInitScript(({theme}) => {
  localStorage.setItem('luna-md-reader-v1', JSON.stringify({ settings:{theme}, imported:[{id:'one',name:'one.md',content:'# Original\n\nOriginal body.',origin:'本地导入',addedAt:1,filePath:'D:\\one.md',fileVersion:'v1'}],activeId:'one'}));
  const listeners = new Set<(event:MessageEvent)=>void>();
  const state = { status:'current', openStatus:'opened', error:'', delay:100, updates:0, opens:0, fileVersion:'v1', fileError:'' };
  Object.assign(window,{__updates:state,chrome:{webview:{
   addEventListener:(_:string,f:(event:MessageEvent)=>void)=>listeners.add(f), removeEventListener:(_:string,f:(event:MessageEvent)=>void)=>listeners.delete(f),
   postMessage:(message:string)=>{
    if(message.startsWith('update:')) state.updates++;
    if(message.startsWith('file:')) {const r=JSON.parse(message.slice(5));setTimeout(()=>listeners.forEach(f=>f({data:{type:'file-result',requestId:r.requestId,ok:!state.fileError,error:state.fileError?{code:state.fileError,message:'',recoveryPath:null}:null,result:state.fileError?null:r.operation==='stat'?{filePath:r.path,exists:true,fileVersion:state.fileVersion}:{content:'# Changed\n\nNew body.',fileVersion:state.fileVersion,filePath:'D:\\one.md',assetRoot:'D:\\',name:'one.md',encoding:'utf-8',lineEnding:'lf',fileKind:'markdown'}}} as MessageEvent)),50);}
   }
  }}});
 },{theme});
 await page.goto('/');await expect(page.locator('article h1')).toHaveAccessibleName('Original');
}
async function settings(page:Page,category='关于Malo') {await clickAction(page,'阅读设置');await page.getByRole('button',{name:category,exact:true}).click();}

for(const theme of THEMES)test('checkboxes and update feedback remain themed: '+theme,async({page})=>{
 await setup(page,theme);await settings(page,'通用');const checks=page.locator('.settings-window input[type=checkbox]');await expect(checks).toHaveCount(3);await expect(page.getByRole('checkbox',{name:'显示格式工具',exact:true})).toBeVisible();
 const styles=await checks.evaluateAll(items=>items.map(el=>({accent:getComputedStyle(el).accentColor,width:getComputedStyle(el).width,height:getComputedStyle(el).height})));expect(styles[0]).toEqual(styles[1]);expect(styles[0]).toEqual(styles[2]);expect(styles[0].accent).not.toBe('auto');
 await checks.first().focus();await page.keyboard.press('Space');await expect(checks.first()).not.toBeChecked();await page.keyboard.press('Space');await expect(checks.first()).toBeChecked();
 await checks.first().evaluate(el=>(el as HTMLInputElement).blur());await page.setViewportSize({width:960,height:900});await page.screenshot({path:test.info().outputPath('settings-general-'+theme+'.png')});
 await page.getByRole('button',{name:'关于Malo',exact:true}).click();await expect(page.locator('.about-brand')).toContainText(version);
 await page.getByRole('button',{name:'如何更新',exact:true}).click();await expect(page.locator('.update-result')).toContainText('请在项目发布页核对版本。先保存文稿并退出 Malo，再运行新版安装包。');expect(await page.evaluate(() => (window as unknown as {__updates:{updates:number}}).__updates.updates)).toBe(0);await expect(page.locator('.settings-window')).toBeVisible();
 await page.screenshot({path:test.info().outputPath('settings-update-'+theme+'.png')});
 await page.setViewportSize({width:540,height:760});expect(await page.locator('.settings-window').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);await page.screenshot({path:test.info().outputPath('settings-update-narrow-'+theme+'.png')});
});
