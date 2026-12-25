# Windows console only. No WebView, registry, shell UI or user profile.
[CmdletBinding()]
param([switch]$Stress)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$windows = Join-Path $repo 'windows'
$base = Join-Path $repo 'work\malo3\native'
$run = Join-Path $base ([Guid]::NewGuid().ToString('N'))
$entry = Join-Path $run 'fixtures\root'
$other = Join-Path $run 'fixtures\other'
$junction = Join-Path $entry 'junction'
$exe = Join-Path $run 'SpaceReaderChecks.exe'
[void][IO.Directory]::CreateDirectory($entry)
[void][IO.Directory]::CreateDirectory($other)
try {
    New-Item -ItemType Junction -Path $junction -Target $other | Out-Null
    & 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /codepage:65001 /target:exe "/out:$exe" /reference:System.Windows.Forms.dll (Join-Path $windows 'LocalLinks.cs') (Join-Path $windows 'DocumentFiles.cs') (Join-Path $PSScriptRoot 'space-native.cs')
    if ($LASTEXITCODE -ne 0) { throw 'C# compile failed.' }
    if ($Stress) { & $exe --stress } else { & $exe }
    if ($LASTEXITCODE -ne 0) { throw 'SpaceReader checks failed.' }
} finally {
    if (Test-Path -LiteralPath $junction) {
        $item = Get-Item -LiteralPath $junction
        if ($item.LinkType -ne 'Junction' -or $item.Target -ne $other) { throw 'Unexpected test link target.' }
        [IO.Directory]::Delete($junction, $false)
    }
    Write-Output "Fixtures $run"
}
