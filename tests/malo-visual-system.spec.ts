import { test, expect, type Page } from '@playwright/test';
import { normalizeSettings } from '../lib/settings';
import { isDarkTheme, resolveTheme, THEMES, THEME_NAMES } from '../lib/themes';
import { clickAction, chooseTheme } from './support/actions';
import { readLibrary } from './support/storage';

const text = '# 留一点颜色给日常\n\n一份文字，也可以有温暖的性格。\n\n## 在阅读中发现\n\n' + '把想法放在熟悉的文字间，留一点空间。\n\n'.repeat(18) + '\n```js\nconst page = "Malo";\n```';
async function seed(page: Page, theme = 'light') {
  await page.addInitScript(({theme,text}) => {
    if (localStorage.getItem('malo-seeded')) return;
    localStorage.setItem('malo-seeded', 'true');
    localStorage.setItem('luna-md-reader-v1', JSON.stringify({
      imported: [{ id:'malo',name:'日常.md',content:text,origin:'本地导入',addedAt:1 }], activeId:'malo',
      settings:{theme,font:'serif',fontSize:20,width:820,zoom:110},
      marks:[{id:'saved',documentId:'malo',heading:'保留位置',percent:20,scrollTop:120,note:'原书签',createdAt:1}],
    }));
  }, {theme,text});
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
}
async function appearance(page: Page) {
  await clickAction(page,'阅读设置');
  const dialog=page.locator('.settings-window');
  await dialog.getByRole('button',{name:'外观',exact:true}).click();
  return dialog;
}

test('four palette migration retains explicit settings and system maps only to originals', () => {
  expect(normalizeSettings().followSystemTheme).toBe(true);
  expect(normalizeSettings({}).followSystemTheme).toBe(true);
  const typography={fontSize:22,width:900,zoom:120};
  expect(THEMES).toEqual(['light','dark']);
  for(const theme of [...THEMES,'paper','ink'] as const) {
    expect(normalizeSettings({theme,...typography})).toMatchObject({theme,followSystemTheme:false,...typography});
    expect(resolveTheme(theme,true,true)).toBe('dark');
    expect(resolveTheme(theme,true,false)).toBe('light');
    const mapped=theme==='dark'||theme==='ink'?'dark':'light';
    expect(resolveTheme(theme,false,true)).toBe(mapped);
    expect(resolveTheme(theme,false,false)).toBe(mapped);
    expect(isDarkTheme(theme)).toBe(['dark','ink'].includes(theme));
  }
  expect(normalizeSettings({theme:'sepia',...typography} as never)).toMatchObject({theme:'light',followSystemTheme:false,...typography});
});

test('new user follows live system changes and manual light overrides system until restored',async({page})=>{
  await page.emulateMedia({colorScheme:'dark'});
  await page.goto('/');
  await expect(page.locator('main')).toHaveClass(/theme-dark/);
  await expect.poll(async()=>(await readLibrary(page)).settings?.followSystemTheme).toBe(true);
  await page.emulateMedia({colorScheme:'light'});
  await expect(page.locator('main')).toHaveClass(/theme-light/);
  const dialog=await appearance(page);
  await expect(dialog.locator('.theme-sample')).toHaveCount(2);
  await expect(dialog.getByRole('switch',{name:'跟随系统',exact:true})).toBeChecked();
  await dialog.getByRole('button',{name:'明亮',exact:true}).click();
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('main')).toHaveClass(/theme-light/);
  await expect(dialog.getByRole('switch',{name:'跟随系统',exact:true})).not.toBeChecked();
  await dialog.getByRole('switch',{name:'跟随系统',exact:true}).check();
  await expect(page.locator('main')).toHaveClass(/theme-dark/);
  await dialog.getByRole('button',{name:'关闭设置',exact:true}).click();
  await expect(page.getByRole('button',{name:'Malo',exact:true})).toHaveCount(1);
  await expect(page.getByRole('menuitem',{name:/切换到[日月]/})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+d');
  await expect(page.locator('main')).toHaveClass(/theme-dark/);
});

test('paper stays intact until explicit choice, preserving bookmarks and typography',async({page})=>{
  await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
  await seed(page,'paper');
  await expect(page.locator('main')).toHaveClass(/theme-light/);
  expect((await readLibrary(page)).settings?.theme).toBe('paper');
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  expect((await readLibrary(page)).settings?.theme).toBe('paper');
  const colors={light:'rgb(255, 255, 255)',dark:'rgb(28, 28, 29)'};
  for(const theme of THEMES){
    await chooseTheme(page,THEME_NAMES[theme]);
    await expect(page.locator('.malo-paper')).toHaveCSS('background-color',colors[theme]);
    await expect.poll(async()=>(await readLibrary(page)).settings?.theme).toBe(theme);
    const state=await readLibrary(page);
    expect(state.settings).toMatchObject({followSystemTheme:false,font:'serif',fontSize:20,width:820,zoom:110});
    expect(state.imported[0].content).toBe(text);
    expect(state.marks?.[0].note).toBe('原书签');
    await page.reload();
    await expect(page.locator('main')).toHaveClass(new RegExp(`theme-${theme}`));
  }
  const dialog=await appearance(page);
  await dialog.getByRole('button',{name:'关于Malo',exact:true}).click();
  await expect(dialog.locator('.about-brand')).toContainText('Malo · 马洛');
  await expect(dialog.locator('.about-brand')).toContainText('malioe');
  expect(await dialog.locator('.about-brand img').getAttribute('src')).toBe('/branding/malo-logo-rounded.png');
});

test('ink editing and source remain dark and narrow choices stay accessible',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await seed(page,'ink');
  await clickAction(page,'源码编辑');
  await expect(page.locator('.cm-editor:visible')).toHaveCSS('color-scheme','dark');
  await expect(page.locator('.cm-editor:visible')).toHaveCSS('background-color','rgb(35, 37, 39)');
  await expect(page.locator('main')).toHaveAttribute('data-storage-state','saved');
  expect((await readLibrary(page)).settings?.theme).toBe('ink');
  const dialog=await appearance(page);
  await page.setViewportSize({width:480,height:640});
  await expect(dialog.locator('.theme-sample')).toHaveCount(2);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  for(const name of THEMES.map(theme=>THEME_NAMES[theme])) await expect(dialog.getByRole('button',{name,exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'明亮',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toHaveClass(/theme-light/);
  await expect(page.locator('.cm-editor:visible')).toHaveCSS('background-color','rgb(242, 246, 247)');
});
