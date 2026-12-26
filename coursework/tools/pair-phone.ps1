# Pair this laptop with a phone over Wireless debugging. The pairing code is typed here and not saved.
$adb = Join-Path (Split-Path -Parent $PSScriptRoot) 'work\phone-test\platform-tools\adb.exe'
if (-not (Test-Path -LiteralPath $adb)) { throw "ADB not found at $adb" }

Write-Host "`n1. On the phone: Wireless debugging > Pair device with pairing code. Keep that box open."
$pairAddress = (Read-Host '   Type the IP address and port shown in that box').Trim()
if ($pairAddress -notmatch '^\d+\.\d+\.\d+\.\d+:\d+$') { throw 'That should look like 192.168.1.23:37123' }
$ip = $pairAddress.Split(':')[0]
if (-not (Test-Connection -ComputerName $ip -Count 2 -Quiet)) {
    Write-Host '   The phone did not answer a ping. Trying to pair anyway...'
}
Write-Host '   Now type the 6-digit code when asked.'
& $adb pair $pairAddress

Write-Host "`n2. Close that box. The main Wireless debugging screen shows another IP address and port."
$port = (Read-Host '   Type only the port from that screen (the number after the colon)').Trim()
if ($port -notmatch '^\d+$') { throw 'Type only the number after the colon' }
& $adb connect "${ip}:$port"
Write-Host ''
& $adb devices
Write-Host 'If the list says "device", you are done. Tell Claude it is connected.'
