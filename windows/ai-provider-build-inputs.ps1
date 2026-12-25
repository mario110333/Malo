param([Parameter(Mandatory)][string]$NativeSourceDirectory)
$cloudSource = Join-Path $NativeSourceDirectory 'AiCloudPlatforms.cs'
if (Test-Path -LiteralPath $cloudSource) {
    $catalog = Join-Path (Split-Path -Parent $NativeSourceDirectory) 'lib/ai-provider-catalog.json'
    $cloudSource
    Join-Path $NativeSourceDirectory 'AiLmStudio.cs'
    Join-Path $NativeSourceDirectory 'AiImage.cs'
    Join-Path $NativeSourceDirectory 'AiTextStream.cs'
    "/resource:$catalog,Malo.AiProviders.json"
}
