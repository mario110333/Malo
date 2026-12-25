$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$output = Join-Path $projectRoot 'work\EncodingDialogTests.exe'
$fixtures = Join-Path $projectRoot ('work\encoding-dialog-tests\' + [Guid]::NewGuid().ToString('N'))
$sources = @((Join-Path $PSScriptRoot 'DocumentFiles.cs'), (Join-Path $PSScriptRoot 'EncodingDialog.cs'), (Join-Path $PSScriptRoot 'NativeTheme.cs'), (Join-Path $projectRoot 'tests\EncodingDialogTests.cs'))
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:exe "/out:$output" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll $sources
if ($LASTEXITCODE -ne 0) { throw 'Dialog tests failed to compile.' }
& $output $fixtures
if ($LASTEXITCODE -ne 0) { throw 'Dialog tests failed.' }
