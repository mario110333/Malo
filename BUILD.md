# 从源码构建 Malo

从 [package.json](package.json) 读取应用版本和渠道。这里使用 `preview` 渠道，`private: true` 用来防止应用被误发到 npm。早期开发在私有仓库中进行。公开历史从经核对的独立源码快照开始，保留原作者署名和许可声明。

## 准备环境

在 Windows x64 上使用 Windows PowerShell 5.1、Node.js 22.13.1 或更新的兼容版本及 pnpm 11.25.0。需要系统的 64 位 .NET Framework 4.x C# 编译器。请先把 ZIP 完整解压到短路径，例如 D 盘下的 Malo 目录。在包含 package.json 的目录执行以下命令。

```powershell
pnpm install --frozen-lockfile
pnpm verify:governance
pnpm exec playwright test --list
pnpm build:windows
```

依赖安装遵循锁文件。网页测试收集与实际执行分开，详见[测试说明](tests/README.md)。单独构建前端可运行 `pnpm build`。原生读写和系统对话框需要桌面宿主。

首次编译会从 NuGet 获取 Microsoft.Web.WebView2 1.0.4191.47，校验 SHA-256 后解包。离线环境请预先准备 pnpm 缓存，并把同一原始包放在 `windows/packages/Microsoft.Web.WebView2.1.0.4191.47.nupkg`。桌面程序运行还需要 Microsoft Edge WebView2 Runtime。

默认构建输出在 `work/windows-dev/<版本>/<时间>/Malo/`。保留整个目录和 Malo-Trial.exe 文件名。试用资料库位于该目录的 UserData。清理前请备份。**独立资料库不会隔离主动保存的外部文件，请用文稿副本测试。** 使用 AI 服务前核实发送范围。操作和备份说明见[使用说明](docs/分享版使用说明.md)。

## 构建安装载荷

下列命令仅用于维护者在独立测试环境中从同一源码复建安装包。请使用全新的输出目录。安装器只为公开预览版登记 MaloPreview 文件类型。旧版和试用版请保留原目录并先单独备份，避免混用资料库。不要覆盖已有程序、资料库或关联设置。

```powershell
$stage = Join-Path (Get-Location) 'work\staging'
powershell -NoProfile -File windows/build-windows.ps1 -BuildOutputRoot $stage
if ($LASTEXITCODE) { throw 'Build failed' }
powershell -NoProfile -File windows/build-installer.ps1 -ReleaseDirectory "$stage\Malo" -Compiler $compiler -Bootstrapper $bootstrapper
```

请提前将 `$compiler` 设为 Inno Setup 6.7.3 的 ISCC.exe 完整路径，将 `$bootstrapper` 设为具有有效 Microsoft 签名的 WebView2 引导程序完整路径。工具需自行从官方获取。安装器脚本、中文语言文件和许可在 [windows/installer](windows/installer/)。编译结果位于 `output/installers/`。自建程序不代表官方签名或已通过安装验收。

## 只编译桌面测试

在默认隔离副本和上述安装载荷都构建完成后，可以单独检查两个桌面测试能否编译。把 `$trial` 设为本次生成的 Malo-Trial.exe 所在目录。保留下方的 `-CompileOnly`，这样不会启动桌面测试。重启测试要求全新的试用目录，不能含 UserData。

```powershell
powershell -NoProfile -File windows/test-desktop-integration.ps1 -CompileOnly
powershell -NoProfile -File windows/test-desktop-save-restart.ps1 -TrialDirectory $trial -CompileOnly
```

## 许可与贡献

Copyright © 2026 malioe 和 Malo 贡献者。自有代码按 [GPL-3.0-only](LICENSE) 授权。参见[版权与源码](COPYRIGHT.md)、[第三方声明](THIRD_PARTY_NOTICES.md)、[字体源码](public/font-sources/)、[品牌与标识](BRANDING.md)和[贡献指南](CONTRIBUTING.md)。
