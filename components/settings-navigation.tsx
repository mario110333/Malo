// The six category marks are part of the approved settings layout (15-01).
const pages = {
  排版: 'M2 19 8.1 4h.6l6.1 15m-10.3-5h7.6m5-2.6c2.1-1.6 5.1-.8 5.1 1.7V19m0-4.5h-3.1a2.3 2.3 0 1 0 0 4.5q2.5 0 3.1-2.1',
  外观: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 3v18M15 4v16m2.8-14.5v13M20 8v8',
  通用: 'M4 7h4m4 0h8M4 17h9m4 0h3M12 7a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0ZM17 17a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0Z',
  'AI 服务': 'M10 4c.9 5 2.3 6.6 7.7 7.7C12.4 13 11 14.8 10 20c-1.1-5.2-2.6-7-7.7-8.3C7.4 10.6 8.9 9 10 4Zm8 0v5m-2.5-2.5h5m-.8 9v4m-2-2h4',
  文档增强: 'M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M7 15l3-3 2.2 2 2.8-3 2.5 3m-8.2-6a.8.8 0 1 1-1.6 0 .8.8 0 0 1 1.6 0Z',
  关于: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v5M12 7.6v.3',
};
export function SettingsCategoryIcon({name}:{name:keyof typeof pages}) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    <path d={pages[name]}/>
  </svg>;
}

const shortcuts = [
  ['窗口',[
    ['打开文件','Ctrl+O'],['新建文档','Ctrl+N'],['全屏 / 退出','F11 / Esc'],
  ]],
  ['当前栏',[
    ['保存 / 另存为','Ctrl+S / Ctrl+Shift+S'],['查找','Ctrl+F'],['上一处 / 下一处','Shift+F3 / F3'],
    ['后退 / 前进','Alt+← / Alt+→'],['文档缩放 / 恢复','Ctrl+滚轮 / Ctrl+0'],
    ['阅读时操作本处书签','B'],['单篇阅读时打开或收起目录','T'],
  ]],
  ['输入框',[
    ['撤销 / 重做','Ctrl+Z / Ctrl+Y'],['全选','Ctrl+A'],['复制 / 粘贴','Ctrl+C / Ctrl+V'],
  ]],
] as const;
export function SettingsShortcuts({t}:{t:(key:string)=>string}) {
  return <section className="settings-section shortcut-section">
    <h4>{t('快捷键')}</h4>
    {shortcuts.map(([label,items])=><section key={label}>
      <h5>{t(label)}</h5>
      {items.map(([name,command])=><div key={name}>
        <span>{t(name)}</span><kbd>{t(command)}</kbd>
      </div>)}
    </section>)}
  </section>;
}
