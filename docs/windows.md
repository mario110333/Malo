# 在 Windows 上安装 Malo

[返回首页](../README.zh-CN.md) · [English](windows.en.md) · [v0.9.1 更新说明](../CHANGELOG.md) · [阅读和编辑](分享版使用说明.md)

## 选对文件

[下载安装包](https://cnb.cool/malioe/Malo/-/releases/download/v0.9.1/Malo-0.9.1-Setup-x64.exe)（约 65 MiB） · [完整源码](https://cnb.cool/malioe/Malo/-/releases/download/v0.9.1/Malo-0.9.1-source.zip) · [查看 v0.9.1 的四份附件与校验值](https://cnb.cool/malioe/Malo/-/releases/tag/v0.9.1)

使用 Malo 只需下载 **Malo-0.9.1-Setup-x64.exe**。自己构建时取 **Malo-0.9.1-source.zip**，参见[构建说明](../BUILD.md)。两份文件各有一个同名的 `.sha256` 校验文件。另见 [GitHub 同版下载](https://github.com/mario110333/Malo/releases/tag/v0.9.1)。

这是 Windows x64 预览版，面向 Windows 10 1903 及以上版本和 Windows 11。安装需要管理员确认，平时读写用普通账户。程序使用 Microsoft Edge WebView2 Runtime。电脑已有运行时时可离线安装，缺少时安装向导会提示联网获取。暂时无法联网，可以取消，等运行时装好后重试。

## 运行前先核对

本版安装包和主程序均未签名。Windows 可能提示发布者未知。请先确认来源，遇到安全软件拦截时暂停安装，保留提示内容，按[安全反馈说明](../SECURITY.md)处理。请勿为运行 Malo 关闭防护。

在安装包所在文件夹打开 PowerShell，复制下面两行。显示 `True` 表示文件与本版记录的 SHA-256 相符。显示 `False` 或找不到文件时不要运行。校验值用于检查内容是否一致，不能证明发布者身份。

```powershell
$expected = '9df4a0a744cb7fa58280d12423204e202e7622dcc2da823638922efdb192df0d'
(Get-FileHash -LiteralPath '.\Malo-0.9.1-Setup-x64.exe' -Algorithm SHA256 -ErrorAction Stop).Hash -eq $expected
```

## 第一次打开

1. 如果手上有旧版资料，先按下文备份。保存仍在编辑的内容，正常退出其他 Malo 窗口。
2. 运行安装包，建议使用默认的 `Program Files\Malo Preview` 目录。桌面快捷方式可以不选。不要把程序装进文稿、资料库或另一份程序所在的目录。
3. 从开始菜单打开 **Malo Preview**。先选一份 Markdown 或 TXT 文稿的副本，改一行，按 Ctrl+S，关掉再打开。标签上的未保存标记消失后，核对磁盘文件里也有这行字。
4. 想用 Malo 打开某类文件，可在 Windows 的「默认应用」里选择。找不到 Malo 时，在「Malo → 设置 → 通用 → Windows 文件关联」检查登记。修复登记和选择默认应用是两个步骤。

## 备份和换机

- 在资料库的「更多资料库操作 → 备份与恢复」创建备份。保管好备份文件，其中可能包含正文、批注和草稿。
- **把原文和图片文件夹一起复制。** 例如 `游记.md` 引用了 `images/lake.jpg`，搬家时要连同 `images` 一起带走。备份里有路径，不代表已经带走对应文件。未载入的文稿可能只留下路径。
- 换到新电脑或从其他版本迁入时，保留原资料库，使用「从备份恢复」。合并后核对同名文稿、未完成的草稿和图片。对来自其他目录的副本，先确认另存位置。

## 更新、异常和卸载

从 v0.9.0 升级时，先保存文稿、备份资料库及原文件，退出 Malo，再运行新版安装包，沿用原来的 Malo Preview 目录。无需先卸载。不要用旧安装包覆盖新版本。

如果保存后看到「需核对」，先点「查询本次保存结果」。无法确认时先把编辑内容保留为独立工作稿，核对磁盘原件和文稿历史。请勿在原件上反复尝试覆盖。

卸载时先备份并退出，在 Windows「设置 → 应用」中找到 **Malo Preview**，选择卸载。常规安装把本机资料放在 `%LOCALAPPDATA%\Malo\Preview`，与程序目录分开。卸载会保留资料库和外部文稿。共享电脑上如需清理个人资料，请先核实备份可用，再单独处理本机数据。

安装权限、系统关联和缺少 WebView2 时的行为仍需更多 Windows 环境验证。遇到问题时可参考[反馈指南](../CONTRIBUTING.md)。
