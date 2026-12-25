function Get-MaloBuildVersion {
    param([Parameter(Mandatory=$true)][string]$ProductVersion)
    # Reject suffixes, zero padding, a fourth field, and values csc cannot represent.
    if ($ProductVersion -cnotmatch '\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z' -or
        ($ProductVersion.Split('.') | Where-Object { [int]$_ -gt 65534 })) {
        throw "Invalid Malo version '$ProductVersion'. Use three decimal fields from 0 to 65534."
    }
    return $ProductVersion
}

function New-MaloVersionSource {
    param([Parameter(Mandatory=$true)][string]$ProductVersion)
    $value = Get-MaloBuildVersion $ProductVersion
    $path = Join-Path ([IO.Path]::GetTempPath()) ('MaloVersion-' + [guid]::NewGuid().ToString('N') + '.cs')
    @"
[assembly: System.Reflection.AssemblyVersion("$value.0")]
[assembly: System.Reflection.AssemblyFileVersion("$value.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("$value")]
"@ | Set-Content -LiteralPath $path -Encoding ASCII
    return $path
}
