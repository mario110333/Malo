import { expect, test, type Page } from '@playwright/test';
import { group, start } from './support/malo-window';
import { chapterHeadings, matchChapters, reviseMatch } from '../lib/chapter-match';

const trees: [string, number][][] = [[["清晨出发",0],["河边的旧路",1],["候车室",1],["站台的时钟",1],["回声",1],["站台广播",0],["回声",1],["回到河边",0]],[["清晨出发",0],["河边的旧路",1],["候车室",1],["站台的钟",1],["售票窗口",1],["站台广播",0],["雨棚下的尾音",1],["回到河边",0]]];
const parsed = trees.map(rows => chapterHeadings(rows.map(([title, depth]) => ({ title, level: 1 + depth * 2 })), true));

test('H05 · 章节树保留层级，重名不猜，明确配对改单章时只撤销涉及的关系', () => {
  const [left, right] = parsed;
  const book = { left, right };
  expect(left.map(row => row.parent)).toEqual([undefined,0,0,0,0,undefined,5,undefined]);
  const base = matchChapters(left,right,[]);
  expect(base.left).toEqual([0,1,2,-1,-1,5,-1,7]);
  const one = matchChapters(left,right,reviseMatch(book,base,{left:3,right:3}));
  const changed = matchChapters(left,right,reviseMatch(book,one,{left:2,right:3}));
  expect(changed.left).toEqual([0,1,3,-1,-1,5,-1,7]);
  expect(changed.right[2]).toBe(-1);
  expect(one.left[3]).toBe(3);
  const dup = matchChapters(left,right,reviseMatch(book,one,{left:6,right:6}));
  expect(dup.left[4]).toBe(-1);
  expect(dup.left[6]).toBe(6);
});

async function open(page: Page, compact=false) {
  const imported = trees.map((tree,i) => ({
    name:i ? '旧站口述记录.md' : '城市采录手记.md', id:String(i), addedAt:i+1, origin:'本地导入',
    content:tree.flatMap(([name, depth]) => ['#'.repeat(1+depth*2)+' '+name,...Array(16).fill(name+' 的现场记录。')]).join('\n\n')
  }));
  await start(page,{imported,activeId:'0',tabSession:{left:group('0'),right:group('1')},
    panels:{left:false},comparison:{left:'0',right:'1',ratio:50,focus:'left',sync:false,positions:{}}},
    compact ? 470 : 1260,compact ? 360 : 824);
  const button = page.getByRole('button',{name:/^联动方式/});
  async function board() {
    await button.click();
    await page.getByRole('menuitem',{name:/章节配对/}).click();
    await expect(dialog).toBeVisible();
  }
  const dialog = page.getByRole('dialog',{name:'章节配对'});
  await board();
  const row = (side:string,i:number) => dialog.locator('.chapter-list[data-side='+side+'] [data-index="'+i+'"]');
  return {dialog,row,board,button,act:(name:string)=>dialog.getByRole('button',{name,exact:true})};
}

test('04-07 · 折叠、过滤保留上级、选两端、换配预告、撤销、应用与离开保护', async({page}) => {
  const { dialog,row,board,button,act } = await open(page);
  const left = (n:number)=>row('left',n), right = (n:number)=>row('right',n);
  await expect(dialog).toContainText('5 对已匹配');
  await left(0).press('ArrowLeft');
  await expect(left(3)).toHaveCount(0);
  const query=dialog.getByRole('searchbox').first();
  await query.fill('回声');
  await expect(left(0)).toBeVisible();
  await expect(left(4)).toContainText('05');
  await expect(left(6)).toContainText('07');
  await expect(left(4)).toContainText('未配对');
  await query.press('Escape');
  await expect(left(3)).toHaveCount(0);
  await left(0).press('ArrowRight');
  await left(3).press('Enter');
  await right(3).press('Enter');
  await expect(dialog).toContainText('6 对已匹配');
  await expect(left(3)).toHaveAccessibleName(/手动/);
  await left(2).click();
  await right(3).hover();
  await expect(dialog.locator('.chapter-preview-message')).toContainText('站台的时钟');
  await expect(dialog.locator('.chapter-preview-message')).toContainText('候车室');
  await right(3).click();
  await expect(left(3)).toContainText('未配对');
  await act('撤销').click();
  await expect(left(3)).toHaveAccessibleName(/站台的钟/);
  await expect(left(2)).toHaveAccessibleName(/自动/);
  await act('全部恢复自动').click();
  await expect(act('继续修改')).toBeFocused();
  await page.keyboard.press('Escape');
  await act('取消').click();
  await act('继续修改').click();
  await act('应用并按章节联动').click();
  await expect(button).toHaveAccessibleName(/按章节/);
  await board();
  await expect(dialog).toContainText('1 对手动');
  await left(3).click();
  await act('解除配对').click();
  await expect(left(3)).toContainText('未配对');
  await page.keyboard.press('Escape');
  await act('放弃修改').click();
  await expect(dialog).toHaveCount(0);
  await board();
  await expect(left(3)).toHaveAccessibleName(/手动/);
  await act('全部恢复自动').click();
  await act('确认恢复').click();
  await expect(dialog).toContainText('5 对已匹配');
  await act('应用').click();
  await expect(dialog).toHaveCount(0);
});

test('栏06 · 章节筛选的 Escape 只清当前栏，输入法末次按键不清词也不选章',async({page})=>{
  const {dialog,row}=await open(page,true);
  const left=dialog.getByRole('searchbox').first(), right=dialog.getByRole('searchbox').last();
  await left.fill('回声');
  await right.fill('售票窗口');
  const composing={keyCode:229};
  for(const key of ['Enter','Escape','ArrowDown']) {
    const handled=await right.evaluate((el,init)=>
      !el.dispatchEvent(new KeyboardEvent('keydown',{...init,bubbles:true,cancelable:true})),{key,...composing});
    expect(handled).toBe(false);
    await expect(row('right',4)).toHaveAttribute('aria-pressed','false');
    await expect(right).toHaveValue('售票窗口');
    await expect(right).toBeFocused();
  }
  await right.press('Escape');
  await expect(right).toHaveValue('');
  await expect(left).toHaveValue('回声');
  await expect(right).toBeFocused();
  await left.press('Escape');
  await expect(left).toHaveValue('');
  await expect(dialog).toBeVisible();
  await left.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('H05 · 窄短窗拖动与键盘跨栏仍可达，退出保留原关系',async({page})=>{
  const { dialog,row,act } = await open(page,true);
  const left=row('left',1),right=row('right',2);
  await left.dragTo(right);
  await expect(left).toHaveAccessibleName(/候车室.*手动/);
  await expect(act('撤销')).toBeInViewport();
  await act('撤销').click();
  await expect(left).toHaveAccessibleName(/河边的旧路.*自动/);
  await row('left',0).press('End');
  await expect(row('left',7)).toBeFocused();
  await act('取消').click();
  await expect(dialog).toHaveCount(0);
});
