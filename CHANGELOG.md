# Malo · Release notes / 版本记录

## v0.9.1 · Windows x64 preview

### What changed

- Before you send a question to AI, expand **Included documents** to see which lines will be shared. The scope notes now appear in English. Quoted text stays in its original language.
- The Document menu, Document AI button and search scope fit better in narrow windows.
- In Word reflow view, revision labels and equation placeholders follow the interface language. Citations still point to the same passage when you switch languages.
- Offline OCR, file comparisons and export errors now give clearer instructions in English. Search errors keep the expression you typed.

### Updating from v0.9.0

Save your work and back up the library, original files and linked images. Quit Malo, then run **Malo-0.9.1-Setup-x64.exe** in the same Malo Preview folder. You can keep your existing library. There’s no need to uninstall v0.9.0 first.

[Installation and backups](docs/windows.en.md) · [Report a problem](https://github.com/mario110333/Malo/issues/new/choose)

## v0.9.1 · Windows x64 公开测试版

### 这次改了什么

- 用英文界面向 AI 提问时，展开「发送范围」就能看懂哪些行会发出、哪些内容不会发出。引用的原文保持原样。
- 缩窄窗口时，英文的文档菜单、全文 AI 按钮和查找范围不再截字。
- 在 Word 内容重排里，修订标记和公式占位提示跟随界面语言。切换语言后，引用仍指向原来的句子。
- 补齐离线 OCR、版本对比和导出错误的英文提示。正则表达式出错时，仍能看到自己输入的表达式。

### 从 v0.9.0 更新

保存文稿，备份资料库、原文件和引用的图片。退出 Malo，运行 **Malo-0.9.1-Setup-x64.exe**，安装到原来的 Malo Preview 目录。无需先卸载，原资料库可以继续用。

[安装与备份](docs/windows.md) · [报告问题](https://github.com/mario110333/Malo/issues/new/choose)

## v0.9.0 · Windows x64 预览版

[下载和安装](docs/windows.md) · [完整使用说明](docs/分享版使用说明.md) · [隐私和联网](PRIVACY.md)

### 拿两篇文稿试试

打开原文和译稿，在「章节配对」里把对应的两节连起来。原文多了一张图、译稿多了几段注释，都可以继续按章节对照。遇到要查的引用，把指针停在本地 Markdown 链接上，先看原句再决定要不要跳过去。

- 在文档空间中沿链接找笔记，查看两篇文稿互相引用的位置。
- 在原图旁校订识别稿。可以导出 Word、PDF 或 EPUB，具体选项取决于文稿类型。
- 草稿保存在本机。保存前发现磁盘文件被改过时，可以先看差异，把自己的修改另存一份。
- 可选的 AI 工具支持选段提问和回查出处。需要自行配置服务。发出前请确认文稿范围和目标服务。

### 使用前请留意

- 重要文稿请先做副本，并单独备份相对路径引用的图片。初次从其他版本迁入时保留旧资料。
- 本版没有数字签名，更新需手动下载。安装包和主程序的本机按需扫描未检出威胁。此前另一份开发测试程序曾被安全软件终止，触发原因尚未确定。遇到拦截请暂停并查看[安全反馈说明](SECURITY.md)。
- 已做隔离安装、升级、卸载和保存中断恢复演练。常规管理员安装、系统文件关联、多版本共存以及缺少运行时的机器尚未完整实测。
- OCR 可能认错字，数字、单位和专名请对照原图。导出后建议在目标阅读器里核对分页、字体和表格。不同 AI 服务的能力和响应时间会有差异。
- 已有资料库在退出后马上重开时偶尔需要多等几秒。大型文档空间的交互性能仍在改进。

遇到问题，请说明你打开了什么类型的文档、做了哪一步、看到了什么。请使用[脱敏示例](CONTRIBUTING.md)。
