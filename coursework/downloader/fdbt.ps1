#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName = 'Download')]
param(
    [Parameter(Mandatory, ParameterSetName = 'List')][switch]$ListAdapters,
    [Parameter(ParameterSetName = 'List')][switch]$AsObject,
    [Parameter(Mandatory, ParameterSetName = 'Download')][uri]$Url,
    [Parameter(Mandatory, ParameterSetName = 'Download')][string[]]$SourceIp,
    [Parameter(Mandatory, ParameterSetName = 'Download')][string]$OutputFile,
    [Parameter(ParameterSetName = 'Download')][string]$Sha256 = '',
    [Parameter(ParameterSetName = 'Download')][string]$TelemetryFile,
    [Parameter(ParameterSetName = 'Download')][ValidateRange(64, 65536)][int]$ChunkKiB = 1024,
    [Parameter(ParameterSetName = 'Download')][ValidateRange(1, 1800)][int]$RequestTimeoutSeconds = 45,
    [Parameter(ParameterSetName = 'Download')][switch]$AllowNonWifi,
    [Parameter(ParameterSetName = 'Download')][switch]$LoopbackFixture,
    [Parameter(ParameterSetName = 'Download')][string]$CancelSignal,
    [Parameter(ParameterSetName = 'Download')][switch]$CompatibleDownload
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'The FDBT transport uses Windows Winsock.' }
if (-not ('Fdbt.Downloader' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'Downloader.cs')
}
if ($ListAdapters) {
    $adapters = [Fdbt.Downloader]::ListAdapters()
    if ($AsObject) { $adapters } else { $adapters | Format-Table -AutoSize }
    return
}

$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile)
if (-not $TelemetryFile) { $TelemetryFile = "$OutputFile.telemetry.jsonl" }
$telemetryPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TelemetryFile)
[void][Fdbt.Downloader]::RunAsync($Url, $SourceIp, $outputPath, $telemetryPath, $Sha256,
    $ChunkKiB * 1024, $RequestTimeoutSeconds, $AllowNonWifi.IsPresent, $LoopbackFixture.IsPresent,
    $CancelSignal, $CompatibleDownload.IsPresent).GetAwaiter().GetResult()
