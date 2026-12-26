# Read-only Windows 11 dual-STA query. No profile, SSID or password access.
$ErrorActionPreference = 'Stop'
if (-not ('WifiAnalyzer.StationQuery' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace WifiAnalyzer {
    public static class StationQuery {
        [DllImport("wlanapi.dll")]
        static extern int WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr client);
        [DllImport("wlanapi.dll")]
        static extern int WlanQueryInterface(IntPtr client, ref Guid adapter, int opcode,
            IntPtr reserved, out uint length, out IntPtr data, IntPtr source);
        [DllImport("wlanapi.dll")]
        static extern void WlanFreeMemory(IntPtr data);
        [DllImport("wlanapi.dll")]
        static extern int WlanCloseHandle(IntPtr client, IntPtr reserved);
        public static int SecondaryCount(Guid adapter) {
            const int wlan_intf_opcode_secondary_sta_interfaces = 17;
            uint version, length;
            IntPtr client, data;
            int status = WlanOpenHandle(2, IntPtr.Zero, out version, out client);
            if (status != 0) throw new Win32Exception(status);
            try {
                status = WlanQueryInterface(client, ref adapter, wlan_intf_opcode_secondary_sta_interfaces,
                    IntPtr.Zero, out length, out data, IntPtr.Zero);
                if (status != 0) throw new Win32Exception(status);
                try {
                    if (data == IntPtr.Zero || length < 4) throw new InvalidOperationException("Missing interface list");
                    return Marshal.ReadInt32(data);
                } finally { WlanFreeMemory(data); }
            } finally { WlanCloseHandle(client, IntPtr.Zero); }
        }
    }
}
'@
}
$adapters = @(Get-NetAdapter -Physical | Where-Object { $_.NdisPhysicalMedium -eq 9 })
Write-Output "Physical Wi-Fi adapters: $($adapters.Count)"
foreach ($adapter in $adapters) {
    try {
        $count = [WifiAnalyzer.StationQuery]::SecondaryCount([Guid]$adapter.InterfaceGuid)
        Write-Output "$($adapter.InterfaceDescription) | Secondary stations exposed by Windows: $count"
    } catch {
        Write-Warning "Secondary station query inconclusive for $($adapter.Name). $($_.Exception.GetBaseException().Message)"
    }
}
netsh.exe wlan show wirelesscapabilities | Select-String 'Interface name|Secondary STA'
