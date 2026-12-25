import { expect, type Page } from '@playwright/test';
import { installSaveRecoveryNative } from './save-recovery-native';

export async function start(page: Page, snapshot: unknown, width=1440, height=925) {
  await page.setViewportSize({width,height});
  await installSaveRecoveryNative(page, 'normal');
  await page.addInitScript(state => {
    if (!localStorage.getItem('seeded')) {
      localStorage.setItem('seeded','true');
      localStorage.setItem('luna-md-reader-v1',JSON.stringify(state));
    }
  }, snapshot);
  await page.goto('/');
  await expect(page.locator('main.reader-shell')).toHaveAttribute('data-storage-state','saved');
  await expect(page.locator('#root:not([inert])')).toHaveCount(1);
  await page.evaluate(()=>document.fonts.ready);
}

export const group = (...ids:string[]) => ({tabs:ids.map(id=>({id})),current:0});
export function sample() {
  const imported = ['a','b','c','d'].map((id,index)=>({
    id,name:id+'.md',origin:'本地导入',addedAt:index+1,
    content:'# 文稿 '+id+'\n\n'+Array.from({length:64},(_,i)=>'第 '+i+' 段，来自 '+id+' 的原句。').join('\n\n'),
  }));
  return {activeId:'a', imported, tabSession:{left:group('a','b','c')}};
}
