# User-facing development-package content. The installer keeps its own existing
# binary allowlist; neither entry copies the workspace docs tree.
function Get-MaloLicenseDocuments {
    @('LICENSE', 'COPYRIGHT.md', 'BRANDING.md', 'THIRD_PARTY_NOTICES.md',
      'ChineseSimplified-LICENSE.txt', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt',
      'public/document-engines/pdfjs/LICENSE')
}

function Copy-MaloPackageDocument {
    param([string]$Source, [string]$Target)
    if (!(Test-Path -LiteralPath $Source -PathType Leaf) -or !(Get-Item -LiteralPath $Source).Length) {
        throw "Package document is missing or empty: $Source"
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $Target) -Force | Out-Null
    Copy-Item -LiteralPath $Source -Destination $Target
}

function Copy-MaloInstallerDocuments {
    param([string]$ReleaseDirectory, [string]$Destination)
    foreach ($relative in Get-MaloLicenseDocuments) {
        Copy-MaloPackageDocument (Join-Path $ReleaseDirectory $relative) (Join-Path $Destination $relative)
    }
    Copy-MaloPackageDocument (Join-Path $ReleaseDirectory 'docs\分享版使用说明.md') (Join-Path $Destination '使用说明.md')
}

function Assert-MaloLiberationSources {
    param([string]$AppDirectory)
    $sources = Join-Path $AppDirectory 'font-sources'
    $fonts = Join-Path $AppDirectory 'document-engines/pdfjs/standard_fonts'
    $index = Get-Content -LiteralPath (Join-Path $sources 'LiberationSans-1.07.4.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $archive = Join-Path $sources 'LiberationSans-1.07.4.zip'
    if ($index.sourceArchive -cne (Split-Path -Leaf $archive) -or
        !(Test-Path -LiteralPath $archive -PathType Leaf) -or
        (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $index.archiveSha256) {
        throw 'Missing or mismatched Liberation Sans source archive.'
    }
    $files = @(Get-ChildItem -LiteralPath $fonts -File -Filter 'LiberationSans-*.ttf')
    if ($files.Count -ne 4 -or $index.fonts.Count -ne 4) { throw 'Review the Liberation Sans font set.' }
    foreach ($file in $files) {
        $record = @($index.fonts | Where-Object { $_.file -ceq $file.Name })
        if ($record.Count -ne 1 -or $record[0].sha256 -ne (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash) {
            throw "Review the corresponding source for $($file.Name)."
        }
    }
}

function Copy-MaloUserPackageContent {
    param([string]$ProjectRoot, [string]$Destination, [string]$WebViewSdkDirectory, [switch]$Trial)
    $package = Get-Content -LiteralPath (Join-Path $ProjectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($package.license -cne 'GPL-3.0-only') { throw 'Check the project license before packaging.' }
    # The Windows SDK notices must come from the version used for this build.
    foreach ($relative in ((Get-MaloLicenseDocuments) + @('docs/分享版使用说明.md', 'public/branding/app-128.png'))) {
        $source = switch ($relative) {
            'ChineseSimplified-LICENSE.txt' { Join-Path $ProjectRoot "windows/installer/$relative" }
            'WebView2-LICENSE.txt' { Join-Path $WebViewSdkDirectory 'LICENSE.txt' }
            'WebView2-NOTICE.txt' { Join-Path $WebViewSdkDirectory 'NOTICE.txt' }
            default { Join-Path $ProjectRoot $relative }
        }
        Copy-MaloPackageDocument $source (Join-Path $Destination $relative)
    }
    # Check copies from Vite, not just the presence of the source files.
    if (Test-Path -LiteralPath (Join-Path $Destination 'app/ai-brands/plamo.png')) {
        throw 'PLaMo artwork has no verified redistribution permission. Use the generic provider icon.'
    }
    foreach ($relative in @('runtime-third-party-notices.txt', 'upgrade-third-party-notices.txt',
        'editor-third-party-notices.txt', 'export-font-notices.txt', 'ai-brands/LICENSE-lobe-icons.txt',
        'ocr/v7-fast/licenses/browser-bundle/base64-js-1.5.1/LICENSE', 'ocr/v7-fast/licenses/core-upstream/libjpeg/README',
        'font-sources/LiberationSans-1.07.4.json', 'document-engines/pdfjs/LICENSE',
        'document-engines/pdfjs/standard_fonts/LICENSE_LIBERATION')) {
        $source = Get-FileHash -LiteralPath (Join-Path $ProjectRoot "public/$relative") -Algorithm SHA256
        $target = Get-FileHash -LiteralPath (Join-Path $Destination "app/$relative") -Algorithm SHA256
        if (!$source.Hash -or $target.Hash -ne $source.Hash) { throw "Missing or changed frontend notice: $relative" }
    }
    Assert-MaloLiberationSources -AppDirectory (Join-Path $Destination 'app')
    $entry = if ($Trial) { '运行 Malo-Trial.exe，保留程序名和整个目录。独立资料库位于旁边的 UserData。主动保存仍会写入所选文件。' }
             else { '本目录用于构建安装包。预览版手动获取更新。' }
    $readme = @"
# Malo · 马洛

![Malo](public/branding/app-128.png)

Malo（马洛）由 malioe 发起，用于 Markdown 阅读、编辑、双文档对照、批注和导出。

$entry 操作与资料保护见[使用说明](docs/分享版使用说明.md)。

Copyright © 2026 malioe 和 Malo 贡献者。自有代码按 [GPL-3.0-only](LICENSE) 授权，适用法律允许的范围内不附带担保。详见[版权与源码说明](COPYRIGHT.md)、[品牌与标识](BRANDING.md)及[第三方声明](THIRD_PARTY_NOTICES.md)。程序不会代替用户选择 Windows 默认应用。
"@
    $readme | Set-Content -LiteralPath (Join-Path $Destination 'README.md') -Encoding UTF8
}

function Write-MaloPackageContentManifest {
    param([string]$Destination)
    $root = [IO.Path]::GetFullPath($Destination).TrimEnd('\','/')
    $links = @()
    foreach ($relative in @('README.md', 'COPYRIGHT.md', 'BRANDING.md', 'THIRD_PARTY_NOTICES.md', 'docs\分享版使用说明.md')) {
        $document = Join-Path $root $relative
        foreach ($match in [regex]::Matches((Get-Content -LiteralPath $document -Raw -Encoding UTF8), '\[[^\]]*\]\(([^)]+)\)')) {
            $link = $match.Groups[1].Value
            if ($link -match '^(?:https?:|mailto:|#)') { continue }
            $file = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $document) ($link -split '#',2)[0]))
            if (-not $file.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Unresolved package link: $relative -> $link" }
            $links += @{ document=$relative.Replace('\','/'); target=$link }
        }
    }
    $inventory = @(Get-ChildItem -LiteralPath $root -Recurse -File | Where-Object { $_.Name -ne 'package-content-manifest.json' } | ForEach-Object {
        @{ path=$_.FullName.Substring($root.Length + 1).Replace('\','/'); bytes=$_.Length; sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
    })
    @{ policy='Explicit user documents, branding and license resources; no development docs or profiles.'; files=$inventory; localLinks=$links } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $root 'package-content-manifest.json') -Encoding UTF8
}

# The installer contains only a subset of the development package. Compare the
# staged bytes (including every lazy frontend chunk) with the original build.
function Assert-MaloInstallerPayload {
    param([string]$ReleaseDirectory, [object[]]$Inventory)
    $manifest = Get-Content -LiteralPath (Join-Path $ReleaseDirectory 'package-content-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $remaining = @{}
    foreach ($entry in $manifest.files) {
        if ($remaining.ContainsKey($entry.path)) { throw "Duplicate build entry: $($entry.path)" }
        $remaining[$entry.path] = $entry.sha256
    }
    foreach ($item in $Inventory) {
        $key = if ($item.path -eq '使用说明.md') { 'docs/分享版使用说明.md' } else { $item.path }
        if (!$remaining.ContainsKey($key) -or $remaining[$key] -ne $item.sha256) {
            throw "Installer file differs from the Windows build: $key"
        }
        $remaining.Remove($key)
    }
    foreach ($required in ((Get-MaloLicenseDocuments) + @('使用说明.md', 'app/runtime-third-party-notices.txt'))) {
        if ($required -notin $Inventory.path) { throw "Missing installer document: $required" }
    }
    foreach ($key in $remaining.Keys) {
        if ($key.StartsWith('app/')) { throw "Missing frontend file: $key" }
    }
}
