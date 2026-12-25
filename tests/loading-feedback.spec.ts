import { test, expect, type Page } from '@playwright/test';
import { clickAction } from './support/actions';
import { readLibrary } from './support/storage';
import { compareWith } from './support/malo';
import { group, sample } from './support/malo-window';
import { installNativeSourceMock, type HeldSourceRead, type NativeSourceMock } from './support/native-source-mock';

async function importPair(page: Page) {
  await page.goto('/');
  await expect(page.locator('.reader-shell')).toHaveAttribute(
    'data-storage-state',
    'saved',
  );
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: 'first.md',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '# First\n\nFirst passage remains readable while preparing editing.',
      ),
    },
    {
      name: 'second.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('# Second\n\nSecond passage.'),
    },
  ]);
  await expect(page.getByRole('heading', { level: 1, name: 'First', exact: true })).toBeVisible();
  await expect
    .poll(async () => (await readLibrary(page)).imported.length)
    .toBe(2);
}

async function assertQuickFeedbackDoesNotFlash(page: Page) {
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.evaluate(async (moduleBase) => {
    const runtimeUrl=`${moduleBase}/tests/support/hook-test-runtime.ts`;
    const indicatorUrl=`${moduleBase}/components/loading-indicator.tsx`;
    const [{React:react,createRoot},indicator]=await Promise.all([import(/* @vite-ignore */ runtimeUrl),import(/* @vite-ignore */ indicatorUrl)]);
    const host=document.createElement('div');host.id='quick-loading-harness';document.body.append(host);
    const root=createRoot(host);
    let flashed=false;
    const observer=new MutationObserver(()=>{flashed ||= !!host.querySelector('.loading-indicator');});
    observer.observe(host,{childList:true,subtree:true});
    const render=(pending:boolean)=>root.render(react.createElement(indicator.LoadingIndicator,{pending,label:'Quick task',scopeKey:'quick'}));
    Object.assign(window,{__quickLoadingHarness:{finish:()=>render(false),flashed:()=>flashed,cleanup:()=>{root.unmount();observer.disconnect();host.remove();}}});
    render(true);
  }, `/@fs/${process.cwd().replaceAll('\\', '/')}`);
  await page.clock.runFor(150);
  await page.evaluate(()=>(window as unknown as {__quickLoadingHarness:{finish:()=>void}}).__quickLoadingHarness.finish());
  await page.clock.runFor(300);
  expect(await page.evaluate(()=>(window as unknown as {__quickLoadingHarness:{flashed:()=>boolean}}).__quickLoadingHarness.flashed())).toBe(false);
  await expect(page.locator('#quick-loading-harness .loading-indicator')).toHaveCount(0);
  await page.evaluate(()=>(window as unknown as {__quickLoadingHarness:{cleanup:()=>void}}).__quickLoadingHarness.cleanup());
}

for (const comparison of [false, true]) {
  test(`cold ${comparison ? 'comparison' : 'single'} body editing shows a local ring without moving the passage`, async ({
    page,
  }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/(?:components\/visual-editor\.tsx|assets\/visual-editor-[\w-]+\.js)(?:\?.*)?$/, async (route) => {
      await gate;
      await route.continue();
    });
    try {
      await importPair(page);
      if (comparison) await compareWith(page,(await readLibrary(page)).imported[1].id);
      const root = page.locator(
        comparison ? '.compare-pane[data-side=left]' : '.reading-stage',
      );
      const passage = root.locator('article:visible p').first();
      const before = (await passage.boundingBox())!;
      await passage.click();
      await expect(root.locator('.loading-indicator')).toContainText(
        '正在准备正文编辑',
      );
      const ring=root.locator('.loading-indicator .loading-ring');
      await expect(ring).toHaveCSS('animation-iteration-count','1');
      await expect.poll(()=>ring.evaluate(node=>node.getAnimations().length)).toBe(0);
      await expect(root.locator('.loading-label')).toBeVisible();
      await expect(passage).toBeVisible();
      const after = (await passage.boundingBox())!;
      expect(after.y).toBe(before.y);
      expect(after.width).toBe(before.width);
      if (comparison)
        await expect(
          page.locator('.compare-pane[data-side=right] .loading-indicator'),
        ).toHaveCount(0);
      release();
      await expect(root.locator('.ProseMirror')).toContainText('First passage');
      await expect(root.locator('.loading-indicator')).toHaveCount(0);
      await expect(
        page.getByText('正在加载编辑器…', { exact: true }),
      ).toHaveCount(0);
    } finally {
      release();
    }
  });
}

test('superseded cold source preparation cannot clear a newer request or mount the wrong document', async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/components/markdown-editor.tsx*', async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await importPair(page);
    await clickAction(page, '源码编辑');
    await expect(page.locator('.loading-indicator')).toContainText(
      '正在准备源码编辑',
    );
    await expect(page.getByRole('heading', { level: 1, name: 'First', exact: true })).toBeVisible();
    await page.locator('#library-trigger').click();
    await page.locator('.doc-open').filter({hasText:'second.md'}).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Second', exact: true })).toBeVisible();
    await expect(page.locator('.loading-indicator')).toHaveCount(0);
    await clickAction(page, '源码编辑');
    await expect(page.locator('.loading-indicator')).toContainText(
      '正在准备源码编辑',
    );
    release();
    await expect(page.locator('.cm-content')).toContainText('Second passage');
    await expect(page.locator('.cm-content')).not.toContainText(
      'First passage',
    );
    await expect(page.locator('.loading-indicator')).toHaveCount(0);
    await assertQuickFeedbackDoesNotFlash(page);
  } finally {
    release();
  }
});

type PreviewJob = { id: number; source: string };
type PreviewHarness = {
  calls: {
    worker: { onmessage: ((event: { data: unknown }) => void) | null };
    job: PreviewJob;
  }[];
};
async function mockPreview(page: Page) {
  await page.addInitScript(() => {
    const state: PreviewHarness = { calls: [] };
    Object.assign(window, { __loadingPreview: state });
    window.Worker = class {
      onmessage = null;
      onerror = null;
      postMessage(job: PreviewJob) {
        if (typeof job.source === 'string')
          state.calls.push({ worker: this, job });
      }
      terminate() {}
    } as unknown as typeof Worker;
  });
}
async function completePreview(page: Page, html?: string) {
  await page.evaluate((html) => {
    const state = (window as unknown as { __loadingPreview: PreviewHarness })
      .__loadingPreview;
    const last = state.calls.at(-1)!;
    last.worker.onmessage!({
      data: {
        id: last.job.id,
        ...(html
          ? { result: { html, toc: [], imagePaths: [] } }
          : { error: true }),
      },
    });
  }, html);
}

test('reduced motion uses a static ring and status text; preview errors end feedback and allow retry', async ({
  page,
}) => {
  await mockPreview(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 480, height: 600 });
  await page.goto('/');
  await page
    .locator('input[accept=".md,.markdown,.txt"]')
    .setInputFiles({
      name: 'long.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('# Long\n\n' + 'Long paragraph.\n\n'.repeat(8000)),
    });
  const indicator = page.locator('.reading-stage > .loading-indicator');
  await expect(indicator).toContainText('正在更新长文预览');
  await expect(page.locator('.reading-stage .reading-end-marker')).toHaveCount(0);
  expect(
    await indicator
      .locator('.loading-ring')
      .evaluate((element) => getComputedStyle(element).animationName),
  ).toBe('none');
  expect(
    await indicator
      .locator('.loading-label')
      .evaluate((element) => getComputedStyle(element).position),
  ).toBe('static');
  const bounds = (await indicator.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(480);
  await completePreview(page);
  await expect(page.getByRole('alert')).toContainText('预览生成失败');
  await expect(indicator).toHaveCount(0);
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(indicator).toBeVisible();
  await completePreview(page, '<h1>Long ready</h1><p>Recovered passage.</p>');
  await expect(page.locator('article:visible')).toContainText(
    'Recovered passage.',
  );
  await expect(indicator).toHaveCount(0);
  expect((await readLibrary(page)).imported[0].content).toContain('# Long');
  await expect(page.locator('.reading-stage .reading-end-marker')).toHaveCount(1);
});

test('comparison long preview waits only on its own side and disappears on completion', async ({
  page,
}) => {
  await mockPreview(page);
  await page.goto('/');
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles([
    {
      name: 'first.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('# First\n\nFirst passage.'),
    },
    {
      name: 'long.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('# Long\n\n' + 'Long paragraph.\n\n'.repeat(8000)),
    },
  ]);
  await expect(page.locator('article:visible h1')).toHaveAccessibleName('First');
  await expect.poll(async ()=>(await readLibrary(page)).imported.length).toBe(2);
  await compareWith(page,(await readLibrary(page)).imported[1].id);
  const left = page.locator('.compare-pane[data-side=left]'),
    right = page.locator('.compare-pane[data-side=right]');
  await expect(right.locator('.loading-indicator')).toBeVisible();
  await expect(right.locator('.reading-end-marker')).toHaveCount(0);
  await expect(left.locator('.loading-indicator')).toHaveCount(0);
  await expect(left.locator('article h1')).toHaveAccessibleName('First');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 480, height: 600 });
  await expect(page.locator('.reading-view-toolbar')).toHaveAttribute('data-compact', 'true');
  await expect.poll(async () => page.evaluate(() => {
    const format = document.querySelector('.workspace-editor-slot')!.getBoundingClientRect();
    const pane = document.querySelector('.compare-pane')!.getBoundingClientRect();
    return format.bottom <= pane.top;
  })).toBe(true);
  const bounds = (await right.locator('.loading-indicator').boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual((await right.boundingBox())!.x);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(480);
  await completePreview(page, '<h1>Long ready</h1>');
  await expect(right.locator('article h1')).toHaveAccessibleName('Long ready');
  await expect(right.locator('.loading-indicator')).toHaveCount(0);
  await expect(right.locator('.reading-end-marker')).toHaveCount(1);
});

type ReadHarness = {
  requests: HeldSourceRead[];
  emit: (data: unknown) => void;
};
test('an old read of the same document cannot end newer feedback; failure preserves the current passage', async ({
  page,
}) => {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    localStorage.setItem(
      'luna-md-reader-v1',
      JSON.stringify({
        activeId: 'a',
        imported: [
          {
            id: 'a',
            name: 'first.md',
            content: '# First\n\nFirst passage.',
            origin: '本地导入',
            addedAt: 1,
          },
          {
            id: 'b',
            name: 'local.md',
            content: '',
            unloaded: true,
            filePath: 'D:\\local.md',
            sourceKind: 'local',
            origin: '本地导入',
            addedAt: 2,
          },
        ],
      }),
    );
    const listeners = new Set<(event: MessageEvent) => void>();
    let source: NativeSourceMock | undefined;
    const state: ReadHarness = {
      requests: [],
      emit: (data) =>
        listeners.forEach((listener) => listener({ data } as MessageEvent)),
    };
    Object.assign(window, {
      __loadingReads: state,
      chrome: {
        webview: {
          addEventListener: (
            _: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.add(listener),
          removeEventListener: (
            _: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.delete(listener),
          postMessage: (message: string) => {
            if (message.startsWith('source:')) {
              source ??= window.createNativeSourceMock({emit:state.emit,resolveDocument:()=>({
                name:'local.md',content:'# Local',filePath:'D:\\local.md',fileVersion:'v1',
                assetRoot:'D:\\',encoding:'utf-8',lineEnding:'none',fileKind:'markdown',
              }),
                hold:()=>true,onHold:read=>state.requests.push(read)});
              source.handle(message);
              return;
            }
            if (!message.startsWith('file:')) return;
            const request = JSON.parse(message.slice(5));
            if (request.operation === 'stat')
              queueMicrotask(() =>
                state.emit({
                  type: 'file-result',
                  requestId: request.requestId,
                  ok: true,
                  result: { filePath: request.path, exists: true, fileVersion: 'v1' }, error: null,
                }),
              );
          },
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('article:visible h1')).toHaveAccessibleName('First');
  if (!await page.locator('#document-library[data-expanded=true]').isVisible()) await page.locator('#library-trigger').click();
  const target = page.locator('.doc-open').filter({ hasText: 'local.md' });
  await target.click();
  await expect(page.locator('.loading-indicator')).toBeVisible();
  await target.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __loadingReads: ReadHarness }).__loadingReads
            .requests.length,
      ),
    )
    .toBe(2);
  await page.evaluate(() => {
    const state = (window as unknown as { __loadingReads: ReadHarness })
      .__loadingReads;
    state.requests[0].complete(undefined, {allowLateSuccess:true});
  });
  await expect(page.locator('.loading-indicator')).toBeVisible();
  await expect(page.locator('article:visible h1')).toHaveAccessibleName('First');
  await page.evaluate(() => {
    const state = (window as unknown as { __loadingReads: ReadHarness })
      .__loadingReads;
    state.requests[1].fail('read-failed');
  });
  await expect(
    page.getByRole('alert').filter({ hasText: '读取本地文件失败' }).first(),
  ).toBeVisible();
  await expect(page.locator('.loading-indicator')).toHaveCount(0);
  await expect(page.locator('article:visible h1')).toHaveAccessibleName('First');
});

async function holdNativeStartup(page: Page) {
  await installNativeSourceMock(page);
  await page.addInitScript(() => {
    const listeners = new Set<(event: MessageEvent) => void>();
    const emit = (data: unknown) => listeners.forEach(listener => listener({ data } as MessageEvent));
    let source: NativeSourceMock | undefined;
    let held: (() => void) | undefined;
    let opening = false;
    const getSource = () => source ??= window.createNativeSourceMock({
      resolveDocument:()=>null,
      emit: data => {
        if (opening && (data as {operation?:string}).operation==='settle') {
          held = () => emit(data);
          document.documentElement.dataset.settling = 'true';
        } else emit(data);
      },
    });
    Object.assign(window, {
      __maloNativeStartup: {
        host: true,
        theme: 'light',
        locale: 'zh-CN',
        pending: true,
      },
      __loadingNativeReady: () => emit({type:'startup-native-ready'}),
      __launchFile: () => {
        opening = true;
        emit(getSource().openDocument({name:'explicit.md',content:'# Explicit file\n\nLaunch target.',
          filePath:'D:/Sample/explicit.md',assetRoot:'D:/Sample/',fileVersion:'v1',
          encoding:'utf-8',lineEnding:'lf',fileKind:'markdown'}));
        emit({type:'startup-native-ready'});
      },
      __finishLaunch: () => {opening=false;held?.();},
      chrome: {
        webview: {
          addEventListener: (
            _: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.add(listener),
          removeEventListener: (
            _: string,
            listener: (event: MessageEvent) => void,
          ) => listeners.delete(listener),
          postMessage: (message: string) => {
            if (message === 'ready') document.documentElement.dataset.bridgeReady = 'true';
            if (!message.startsWith('source:')) return;
            getSource().handle(message);
          },
        },
      },
    });
  });
}

async function releaseNativeStartup(page: Page) {
  await page.evaluate(() => (window as unknown as { __loadingNativeReady: () => void }).__loadingNativeReady());
  await expect(page.locator('#startup-shell')).toHaveCount(0);
}

test('编辑器预加载失败不遮住已恢复的文稿，宿主交接后仍可阅读',async({page})=>{
  await holdNativeStartup(page);
  await page.addInitScript(s=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(s)),sample());
  let failed=0;
  await page.route(/\/(assets\/visual-editor-.*\.js|components\/visual-editor\.tsx.*)$/,async route=>{
    await route.abort();
    failed++;
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-bridge-ready','true');
  await expect.poll(()=>failed).toBeGreaterThan(0);
  await expect(page.locator('#startup-shell')).not.toHaveAttribute('data-stage','error',{timeout:1000});
  await releaseNativeStartup(page);
  await expect(page.locator('article h1').first()).toHaveAccessibleName('文稿 a');
  await expect(page.locator('#root')).not.toHaveAttribute('inert','');
});

test('T04 · 显式打开等来源交接完再撤下启动层，旧稿不接收抢先输入',async({page})=>{
  await holdNativeStartup(page);
  await page.addInitScript(s=>{
    localStorage.setItem('luna-md-reader-v1',JSON.stringify(s));
    addEventListener('malo-startup-released',()=>{
      document.documentElement.dataset.firstTitle=document.querySelector<HTMLElement>('article h1')?.innerText ?? '';
    },{once:true});
  },sample());
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-bridge-ready','true');
  await expect(page.locator('article h1').first()).toContainText('文稿 a');
  await page.evaluate(()=>(window as unknown as {__launchFile():void}).__launchFile());
  await expect(page.locator('html')).toHaveAttribute('data-settling','true');
  await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  await expect(page.locator('#root')).toHaveAttribute('inert','');
  await page.keyboard.press('Control+n');
  await page.evaluate(()=>(window as unknown as {__finishLaunch():void}).__finishLaunch());
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-first-title','Explicit file');
  await expect(page.locator('article h1').first()).toHaveAccessibleName('Explicit file');
  await expect.poll(async()=>(await readLibrary(page)).imported.map(doc=>doc.name).sort())
    .toEqual(['a.md','b.md','c.md','d.md','explicit.md']);
});

test('03-02 · 缺稿提示不能抢在宿主交接前解锁新建和打开', async ({page}) => {
  await holdNativeStartup(page);
  const [draft,hidden]=sample().imported;
  await page.addInitScript(state=>localStorage.setItem('luna-md-reader-v1',JSON.stringify(state)),{
    activeId:'gone',tabSession:{left:group('gone','a','b')},
    imported:[{...draft,draft:'保留的工作稿'},hidden],
  });
  let choosers=0;
  page.on('filechooser',()=>{choosers++;});
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-bridge-ready','true');
  await expect(page.locator('.malo-survivors button')).toHaveCount(2);
  await expect.soft(page.locator('#startup-shell')).toBeVisible({timeout:1000});
  await page.keyboard.press('Control+o');
  await page.keyboard.press('Control+n');
  await releaseNativeStartup(page);
  expect(choosers).toBe(0);
  await expect(page.locator('#root')).not.toHaveAttribute('inert','');
  await expect(page.locator('.editor-error')).toContainText('上次的部分文档无法恢复');
  await expect(page.locator('.malo-tab')).toHaveCount(0);
  await page.locator('.malo-survivors').getByRole('button',{name:/a\.md/}).click();
  await expect(page.locator('.malo-paper')).toContainText('保留的工作稿');
  expect((await readLibrary(page)).imported.map(doc=>doc.id).sort()).toEqual(['a','b']);
});

test('empty native startup completes only after the host dispatch is finished', async ({
  page,
}, info) => {
  await page.setViewportSize({width:952,height:592});
  await holdNativeStartup(page);
  await page.goto('/');
  await expect(page.locator('.malo-blank')).toBeVisible();
  await expect(page.locator('#root')).toHaveAttribute('inert','');
  await expect(page.locator('#startup-shell')).toBeVisible();
  await expect(page.locator('#startup-label')).toHaveText('正在准备工作区…');
  expect(await page.locator('.startup-card').boundingBox()).toEqual({x:0,y:0,width:952,height:592});
  await expect(page.locator('.startup-logo')).toHaveAttribute('src',/branding\/startup\/word-(light|dark)\.png$/);
  await expect(page.locator('.startup-card')).toHaveCSS('box-shadow','none');
  await page.screenshot({path:info.outputPath('startup-compact.png')});
  await releaseNativeStartup(page);
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await expect(page.locator('.malo-paper')).toBeVisible();
  await expect(page.locator('.malo-brand img')).toBeVisible();
  await page.screenshot({path:info.outputPath('ready-compact.png')});
  await expect(
    page.locator('.malo-empty-actions').getByRole('button', { name: '打开文件', exact: true }),
  ).toBeVisible();
});

test('local loading acknowledges once and keeps its real text visible until work ends',async ({page})=>{
  await page.goto('/');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await page.evaluate(async base=>{
    const [{React,createRoot},{LoadingIndicator}]=await Promise.all([
      import(/* @vite-ignore */ base+'/tests/support/hook-test-runtime.ts'),
      import(/* @vite-ignore */ base+'/components/loading-indicator.tsx'),
    ]);
    const holder=document.createElement('div');
    holder.id='local-loading-test';
    Object.assign(holder.style,{position:'fixed',inset:'0',width:'160px'});
    document.body.appendChild(holder);
    const root=createRoot(holder);
    const update=(pending:boolean)=>root.render(React.createElement(LoadingIndicator,{pending,label:'正在读取本地文档…'}));
    update(true);
    Object.assign(window,{__endLoadingTest:()=>update(false)});
  },`/@fs/${process.cwd().replaceAll('\\','/')}`);
  const indicator=page.locator('#local-loading-test .loading-indicator');
  const ring=indicator.locator('.loading-ring');
  await expect(indicator.locator('.loading-label')).toBeVisible();
  await expect(ring).toHaveCSS('animation-iteration-count','1');
  await expect.poll(()=>ring.evaluate(node=>node.getAnimations().length)).toBe(0);
  await expect(indicator).toHaveText('正在读取本地文档…');
  expect(await indicator.evaluate(node=>node.getBoundingClientRect().right)).toBeLessThanOrEqual(160);
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(ring).toHaveCSS('animation-name','none');
  await page.evaluate(()=>(window as unknown as {__endLoadingTest:()=>void}).__endLoadingTest());
  await expect(indicator).toHaveCount(0);
});

test('03-03 · 资料库被占用时可直接重试，解锁后恢复原稿再交接宿主',async({page,context})=>{
  const blocker=await context.newPage();
  await blocker.route('**/__hold_library__',route=>route.fulfill({contentType:'text/html',body:'<title>Isolated library</title>'}));
  await blocker.goto('/__hold_library__');
  const [doc]=sample().imported;
  const seed=JSON.stringify({activeId:'a',imported:[{...doc,draft:'尚未写回的草稿'}]});
  await blocker.evaluate(async raw=>{
    localStorage.setItem('luna-md-reader-v1',raw);
    // Keep an older connection open so the reader receives a real blocked upgrade.
    await new Promise<void>((resolve,reject)=>{
      const request=indexedDB.open('moonreader-library',1);
      request.onsuccess=()=>{Object.assign(window,{heldLibrary:request.result});resolve();};
      request.onerror=()=>reject(request.error);
    });
  },seed);
  await holdNativeStartup(page);
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('原数据已保留');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  expect(await page.evaluate(()=>localStorage.getItem('luna-md-reader-v1'))).toBe(seed);
  await blocker.close();
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-bridge-ready','true');
  await expect(page.locator('#startup-shell')).toBeVisible();
  await releaseNativeStartup(page);
  await expect(page.locator('.malo-paper')).toContainText('尚未写回的草稿');
  expect((await readLibrary(page)).imported).toMatchObject([{id:'a',draft:'尚未写回的草稿',content:doc.content}]);
});

test('storage failure releases the startup cover and leaves the retained data with actionable retry', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('luna-md-reader-v1', '{broken'),
  );
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('原数据已保留');
  await expect(page.locator('#startup-shell')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: '重试', exact: true }),
  ).toBeVisible();
  const layout = await page.locator('.startup-fallback').evaluate(element => {
    const card = element.querySelector('.startup-card')!.getBoundingClientRect();
    const logo = element.querySelector('.startup-logo')!.getBoundingClientRect();
    const label = element.querySelector('.startup-label')!.getBoundingClientRect();
    const actions = element.querySelector('.startup-actions')!.getBoundingClientRect();
    return { wordAboveLabel:logo.left >= card.left && logo.bottom < label.top,
      statusAboveRetry:label.bottom < actions.y, fits:actions.bottom < card.bottom };
  });
  expect(layout).toEqual({ wordAboveLabel:true, statusAboveRetry:true, fits:true });
  await expect(page.locator('.startup-fallback .startup-track')).toBeHidden();
  expect(
    await page.evaluate(() => localStorage.getItem('luna-md-reader-v1')),
  ).toBe('{broken');
});
