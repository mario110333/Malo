import {test,expect} from '@playwright/test';
import {readLibrary} from './support/storage';
test('another writer is identified and the blocked window can back up its current snapshot',async({page})=>{
 await page.goto('/');await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
 await page.locator('input[type=file]').setInputFiles({name:'safe.md',mimeType:'text/plain',buffer:Buffer.from('# Keep this document')});
 await expect.poll(async()=>(await readLibrary(page)).imported.length).toBe(1);
 await page.evaluate(async()=>{await new Promise<void>((resolve,reject)=>{const r=indexedDB.open('moonreader-library');r.onsuccess=()=>{const db=r.result;const tx=db.transaction('metadata','readwrite');const store=tx.objectStore('metadata');const get=store.get('state');get.onsuccess=()=>store.put({...get.result,revision:get.result.revision+1},'state');tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error);};});});
 await page.getByRole('button',{name:'收起左侧文档库'}).click();
 const error=page.locator('.storage-error');await expect(error).toContainText('资料库已被其他月读窗口更新');
 const download=page.waitForEvent('download');await error.getByRole('button',{name:'创建备份'}).click();const result=await download;expect(await result.failure()).toBeNull();
 const data=await readLibrary(page);expect(data.imported[0].content).toBe('# Keep this document');
 const stream=await result.createReadStream();const chunks=[];for await(const chunk of stream!)chunks.push(chunk);const backup=JSON.parse(Buffer.concat(chunks).toString());expect(backup.snapshot.imported[0].content).toBe('# Keep this document');
});
