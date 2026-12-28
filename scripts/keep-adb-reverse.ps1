# Keeps the USB phone's loopback tunnel to the local Katisha API alive.
#
# A debug Katisha app build talks to http://127.0.0.1:5001/api, which on the
# phone is forwarded to this PC's local API through `adb reverse`. That tunnel
# can disappear when the USB connection hiccups, the phone reconnects or the
# adb server restarts; this script puts it back within a few seconds.
#
# Usage (from the repo root, with the phone connected over USB):
#   powershell -ExecutionPolicy Bypass -File server/scripts/keep-adb-reverse.ps1
# Optional first argument changes the port (default 5001).
param([int]$Port = 5001)

Write-Host "[tunnel] keeping adb reverse tcp:$Port -> tcp:$Port alive every 4s (Ctrl+C to stop)"
while ($true) {
  try {
    $devices = & adb devices 2>$null | Select-String -Pattern "`tdevice$"
    if ($devices) {
      $list = & adb reverse --list 2>$null | Out-String
      if ($list -notmatch "tcp:$Port\s+tcp:$Port") {
        & adb reverse "tcp:$Port" "tcp:$Port" 2>$null | Out-Null
        Write-Host "[tunnel] restored tcp:$Port at $(Get-Date -Format 'HH:mm:ss')"
      }
    }
  } catch {
    # adb briefly unavailable while the device reconnects; retry next tick.
  }
  Start-Sleep -Seconds 4
}
