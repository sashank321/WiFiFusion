#Requires -Version 7.4
param([Parameter(Mandatory)][ValidateSet('adapters', 'download', 'wifi', 'connect')][string]$Action)

$ErrorActionPreference = 'Stop'
$client = Join-Path $PSScriptRoot 'fdbt.ps1'
if ($Action -eq 'adapters') {
    ConvertTo-Json -InputObject @(& $client -ListAdapters -AsObject) -Compress
    return
}

if ($Action -in 'wifi', 'connect') {
    Add-Type -Path (Join-Path $PSScriptRoot 'WifiControl.cs')
    if ($Action -eq 'wifi') {
        ConvertTo-Json -InputObject @([Fdbt.WifiControl]::List()) -Depth 4 -Compress
    } else {
        $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
        [Fdbt.WifiControl]::Connect($request.id, $request.profile)
        '{"accepted":true}'
    }
    return
}

$job = [Console]::In.ReadToEnd() | ConvertFrom-Json
& $client -Url $job.url -SourceIp ([string[]]$job.sources) -OutputFile $job.output `
    -TelemetryFile $job.telemetry -Sha256 $job.sha256 -LoopbackFixture:([bool]$job.fixture) -CancelSignal $job.cancelSignal `
    -CompatibleDownload:([bool]$job.compatible) -AllowNonWifi:([bool]$job.allowNonWifi)
