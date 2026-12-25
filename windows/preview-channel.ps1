# The source version comes from package.json. Never use a private release directory.
function Get-MaloPreviewIdentity {
    param([string]$ProjectRoot, [string]$Node)
    $package = Get-Content -LiteralPath (Join-Path $ProjectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($package.name -cne 'malo' -or $package.maloChannel -cne 'preview' -or $package.private -ne $true -or $package.license -cne 'GPL-3.0-only') { throw 'Incorrect preview channel or project.' }
    $version = Get-MaloBuildVersion $package.version
    $id = & $Node (Join-Path $ProjectRoot 'tools\build-id.mjs')
    if ($LASTEXITCODE -ne 0 -or $id -cnotmatch '^[0-9a-f]{64}$') { throw 'Missing preview build identity.' }
    return @{ version=$version; source=$id }
}
function Assert-MaloPreviewBuild {
    param([string]$Directory, [hashtable]$Identity, [switch]$Trial)
    $name = if ($Trial) { 'Malo-Trial.exe' } else { 'Malo.exe' }
    $manifest = Get-Content -LiteralPath (Join-Path $Directory 'release-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.channel -cne 'preview' -or $manifest.version -cne $Identity.version -or
        $manifest.product -cne 'Malo' -or $manifest.developer -cne 'malioe' -or $manifest.executable -cne $name -or
        $manifest.sourceSha256 -cne $Identity.source) { throw 'Mismatched preview build, channel or source.' }
    if ((Test-Path -LiteralPath (Join-Path $Directory 'update-source.json')) -or
        (Test-Path -LiteralPath (Join-Path $Directory 'UserData'))) { throw 'Private state in preview build.' }
    foreach ($file in @($name,'Malo.ico','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','app\index.html','package-content-manifest.json')) {
        if (!(Test-Path -LiteralPath (Join-Path $Directory $file) -PathType Leaf)) { throw "Missing build file: $file" }
    }
    $exe = Join-Path $Directory $name
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    if ($info.ProductVersion -cne $Identity.version -or $info.FileVersion -cne ($Identity.version + '.0') -or
        $info.ProductName -cne 'Malo' -or $info.CompanyName -cne 'malioe' -or
        $manifest.executableSha256 -ne (Get-FileHash -LiteralPath $exe).Hash) { throw 'Incorrect preview executable.' }
    $inventory = Get-Content -LiteralPath (Join-Path $Directory 'package-content-manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $map = @{}
    foreach ($file in $inventory.files) {
        if (!$file.path -or $map.ContainsKey($file.path)) { throw 'Duplicate or empty build path.' }
        $map[$file.path] = $file.sha256
    }
    foreach ($item in (Get-ChildItem -LiteralPath $Directory -Recurse -Force)) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked build content.' }
        if ($item.PSIsContainer) { continue }
        $relative = $item.FullName.Substring($Directory.Length + 1).Replace('\','/')
        if ($relative -eq 'package-content-manifest.json') { continue }
        if (!$map.ContainsKey($relative) -or $map[$relative] -ne (Get-FileHash -LiteralPath $item.FullName).Hash) { throw "Altered build content: $relative" }
        $map.Remove($relative)
    }
    if ($map.Count) { throw 'Missing build content.' }
}
