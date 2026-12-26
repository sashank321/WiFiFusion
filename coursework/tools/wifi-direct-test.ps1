<#
.SYNOPSIS
Check whether this laptop can stay on Wi-Fi while also using a phone over Wi-Fi Direct.
.DESCRIPTION
Without -Phone: list nearby Wi-Fi Direct devices. Nothing is connected.
With -Phone -LinkOnly: connect, check normal Wi-Fi still downloads, then disconnect. No phone app or mobile data needed.
With -Phone: connect to that device, download through both links together, then disconnect.
Uses about 2 x MB megabytes of the phone's data. Run in Windows PowerShell 5.1.
.EXAMPLE
powershell -ExecutionPolicy Bypass -File tools\wifi-direct-test.ps1
powershell -ExecutionPolicy Bypass -File tools\wifi-direct-test.ps1 -Phone 'Galaxy' -LinkOnly
powershell -ExecutionPolicy Bypass -File tools\wifi-direct-test.ps1 -Phone 'Galaxy' -ProxyPort 8080
#>
[CmdletBinding()]
param(
    [string]$Phone,
    [switch]$LinkOnly,
    [switch]$PhoneHosts,
    [int]$ProxyPort = 8080,
    [ValidateRange(1, 100)][int]$MB = 10,
    [string]$Url = 'https://dl.google.com/android/repository/android-ndk-r27c-windows.zip'
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'Run this with powershell.exe (Windows PowerShell 5.1), not pwsh.' }

$fw = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$meta = Join-Path $env:WINDIR 'System32\WinMetadata'
$refs = @("$fw\System.Runtime.dll", "$fw\System.Runtime.InteropServices.WindowsRuntime.dll",
    "$meta\Windows.Foundation.winmd", "$meta\Windows.Devices.winmd", "$meta\Windows.Networking.winmd")
$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using Windows.Foundation;
using Windows.Devices.Enumeration;
using Windows.Devices.WiFiDirect;
public static class DirectLink {
    [DllImport("wlanapi.dll")] static extern int WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr client);
    [DllImport("wlanapi.dll")] static extern int WlanQueryInterface(IntPtr client, ref Guid adapter, int opcode, IntPtr reserved, out uint length, out IntPtr data, IntPtr type);
    [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr data);
    [DllImport("wlanapi.dll")] static extern int WlanCloseHandle(IntPtr client, IntPtr reserved);
    public static string Channel(Guid adapter) {
        uint version, length; IntPtr client, data;
        int status = WlanOpenHandle(2, IntPtr.Zero, out version, out client);
        if (status != 0) return "unknown (" + status + ")";
        try {
            status = WlanQueryInterface(client, ref adapter, 8, IntPtr.Zero, out length, out data, IntPtr.Zero); // channel number
            if (status != 0) return "unknown (" + status + ")";
            try { return Marshal.ReadInt32(data).ToString(); } finally { WlanFreeMemory(data); }
        } finally { WlanCloseHandle(client, IntPtr.Zero); }
    }
    static WiFiDirectDevice device;
    static DeviceInformation pairedHere;
    public static string LocalIp, RemoteIp;
    static T Wait<T>(IAsyncOperation<T> operation, int seconds, string step) {
        DateTime limit = DateTime.UtcNow.AddSeconds(seconds);
        while (operation.Status == AsyncStatus.Started) {
            if (DateTime.UtcNow > limit) { operation.Cancel(); throw new TimeoutException(step + " timed out"); }
            Thread.Sleep(50);
        }
        if (operation.Status != AsyncStatus.Completed) throw new InvalidOperationException(step + " failed: " + operation.ErrorCode.Message);
        return operation.GetResults();
    }
    static DeviceInformationCollection Find() {
        string selector = WiFiDirectDevice.GetDeviceSelector(WiFiDirectDeviceSelectorType.AssociationEndpoint);
        return Wait(DeviceInformation.FindAllAsync(selector), 45, "Search");
    }
    public static string[] Scan() {
        var names = new List<string>();
        foreach (DeviceInformation d in Find()) names.Add(d.Name);
        return names.ToArray();
    }
    public static void Connect(string name, bool phoneHosts) {
        var matches = new List<DeviceInformation>();
        // Phones answer searches intermittently.
        for (int attempt = 0; attempt < 4 && matches.Count == 0; attempt++)
            foreach (DeviceInformation d in Find())
                if (d.Name.IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0) matches.Add(d);
        if (matches.Count != 1) throw new InvalidOperationException("Expected one matching device, found " + matches.Count);
        DeviceInformation target = matches[0];
        WiFiDirectConnectionParameters options = null;
        Console.WriteLine("  Already paired: " + target.Pairing.IsPaired + ", can pair: " + target.Pairing.CanPair);
        // Invitation makes the laptop host unless the phone already runs a group. Negotiation lets the phone host.
        var procedures = phoneHosts
            ? new[] { WiFiDirectPairingProcedure.GroupOwnerNegotiation }
            : new[] { WiFiDirectPairingProcedure.Invitation, WiFiDirectPairingProcedure.GroupOwnerNegotiation };
        foreach (var procedure in procedures) {
            options = new WiFiDirectConnectionParameters();
            options.GroupOwnerIntent = 0; // Used by negotiation: prefer the phone as host.
            options.PreferredPairingProcedure = procedure;
            options.PreferenceOrderedConfigurationMethods.Add(WiFiDirectConfigurationMethod.PushButton);
            if (target.Pairing.IsPaired) break;
            DeviceInformationCustomPairing custom = target.Pairing.Custom;
            TypedEventHandler<DeviceInformationCustomPairing, DevicePairingRequestedEventArgs> accept = (s, e) => {
                Console.WriteLine("  Pairing method: " + e.PairingKind);
                e.Accept();
            };
            custom.PairingRequested += accept;
            DevicePairingResult result = Wait(custom.PairAsync(DevicePairingKinds.ConfirmOnly,
                DevicePairingProtectionLevel.Default, options), 60, "Pairing");
            custom.PairingRequested -= accept;
            Console.WriteLine("  " + procedure + ": " + result.Status);
            if (result.Status == DevicePairingResultStatus.Paired) { pairedHere = target; break; }
            if (procedure == WiFiDirectPairingProcedure.GroupOwnerNegotiation) throw new InvalidOperationException("Pairing: " + result.Status);
        }
        device = Wait(WiFiDirectDevice.FromIdAsync(target.Id, options), 45, "Connection");
        if (device == null) throw new InvalidOperationException("Windows returned no connection");
        foreach (var pair in device.GetConnectionEndpointPairs()) {
            LocalIp = pair.LocalHostName.CanonicalName;
            RemoteIp = pair.RemoteHostName.CanonicalName;
        }
    }
    public static void Close() {
        if (device != null) { device.Dispose(); device = null; }
        if (pairedHere != null) { Wait(pairedHere.Pairing.UnpairAsync(), 20, "Unpairing"); pairedHere = null; }
    }
}
'@
# Add-Type cannot reference .winmd files, so use the compiler that ships with Windows.
$buildDir = Join-Path $env:TEMP ('wifi-direct-test-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($buildDir)
[IO.File]::WriteAllText("$buildDir\DirectLink.cs", $source)
$compilerArgs = @('/nologo', '/target:library', "/out:$buildDir\DirectLink.dll") + ($refs | ForEach-Object { "/reference:$_" }) + "$buildDir\DirectLink.cs"
$compilerOutput = & "$fw\csc.exe" @compilerArgs
if ($LASTEXITCODE -ne 0) { throw "Compile failed: $($compilerOutput -join ' ')" }
Add-Type -Path "$buildDir\DirectLink.dll"

function Get-MainWifi {
    $adapter = Get-NetAdapter -Physical | Where-Object { $_.NdisPhysicalMedium -eq 9 -and $_.Status -eq 'Up' } | Select-Object -First 1
    if (-not $adapter) { return $null }
    Get-NetIPAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1 -ExpandProperty IPAddress
}
function Start-Pull([string]$Label, [int]$Part, [string[]]$Route) {
    $size = $MB * 1MB
    $range = '{0}-{1}' -f ($Part * $size), (($Part + 1) * $size - 1)
    Start-Job -ArgumentList $Label, $range, $Url, $Route -ScriptBlock {
        param($Label, $Range, $Url, $Route)
        $line = & curl.exe @Route --range $Range --max-time 90 -sS -o NUL -w '%{http_code} %{size_download} %{time_total}' $Url 2>&1 | Out-String
        '{0}|{1}' -f $Label, $line.Trim()
    }
}
function Show-Pulls($Jobs) {
    $ok = $true
    foreach ($text in ($Jobs | Wait-Job | Receive-Job)) {
        $label, $line = $text -split '\|', 2
        if ($line -match '^206 (\d+) ([\d.]+)$' -and [long]$Matches[1] -eq $MB * 1MB) {
            Write-Host ('  {0}: {1:N1} Mbps' -f $label, ([long]$Matches[1] * 8 / 1e6 / [double]$Matches[2]))
        } else { $ok = $false; Write-Host "  ${label}: FAILED ($line)" }
    }
    $Jobs | Remove-Job
    return $ok
}

if (-not $Phone) {
    Write-Host 'Searching for Wi-Fi Direct devices...'
    $names = [DirectLink]::Scan()
    if ($names.Count) { $names | ForEach-Object { "  $_" } } else { '  None found. The search itself worked.' }
    exit 0
}

$before = Get-MainWifi
if (-not $before) { throw 'Connect the laptop to normal Wi-Fi first.' }
Write-Host 'Before linking the phone:'
[void](Show-Pulls @(Start-Pull 'Wi-Fi alone' 4 @('--noproxy', '*', '--interface', $before)))
try {
    Write-Host "Connecting to $Phone. Accept the request on the phone if one appears."
    [DirectLink]::Connect($Phone, [bool]$PhoneHosts)
    Start-Sleep -Seconds 3
    $after = Get-MainWifi
    Write-Host "Phone link: up. Normal Wi-Fi: $(if ($after) { 'still up' } else { 'DROPPED' })"
    if (-not $after) { throw 'Windows dropped normal Wi-Fi, so the two links cannot run together.' }
    Write-Host "Phone address: $([DirectLink]::RemoteIp)  Laptop address: $([DirectLink]::LocalIp)"
    $wifi = @('--noproxy', '*', '--interface', $after)
    if ($LinkOnly) {
        Get-NetAdapter -IncludeHidden | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceDescription -match 'Wi-Fi' } |
            ForEach-Object { Write-Host "  $($_.InterfaceDescription): channel $([DirectLink]::Channel([Guid]$_.InterfaceGuid)), $($_.LinkSpeed)" }
        $ok = $true
        foreach ($run in 1..5) { if (-not (Show-Pulls @(Start-Pull "Wi-Fi while linked, run $run" $run $wifi))) { $ok = $false } }
        if ($ok) { Write-Host 'PASS: normal Wi-Fi kept working with the phone linked.'; exit 0 }
        Write-Host 'NOT PASSED: normal Wi-Fi stopped downloading.'; exit 1
    }
    $direct = @('--interface', [DirectLink]::LocalIp, '--proxy', "http://$([DirectLink]::RemoteIp):$ProxyPort")
    Write-Host 'One at a time:'
    $a = Show-Pulls @(Start-Pull 'Wi-Fi' 0 $wifi)
    $b = Show-Pulls @(Start-Pull 'Phone' 1 $direct)
    Write-Host 'Both together:'
    $c = Show-Pulls @((Start-Pull 'Wi-Fi' 2 $wifi), (Start-Pull 'Phone' 3 $direct))
    if ($a -and $b -and $c) { Write-Host 'PASS: both links carried data at the same time. Compare the speeds above for the gain.' }
    else { Write-Host 'NOT PASSED: at least one download failed.'; exit 1 }
}
finally { [DirectLink]::Close() }
