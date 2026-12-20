# 隐藏 / 恢复调试浏览器窗口（按 user-data-dir 关键字匹配进程，只动自己的调试实例）
# 用法:
#   powershell -NoProfile -ExecutionPolicy Bypass -File silence.ps1 -ProfileKey "cdp-agent-profile"
#   powershell -NoProfile -ExecutionPolicy Bypass -File silence.ps1 -ProfileKey "cdp-agent-profile" -Show
param(
    [string]$ProfileKey = "cdp-agent-profile",
    [switch]$Show
)

Add-Type -Namespace CdpKit -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
'@

$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*$ProfileKey*" }

if (-not $procs) { Write-Output "no-match"; exit 0 }

$done = 0
foreach ($p in $procs) {
    $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
    if ($gp -and $gp.MainWindowHandle -ne [IntPtr]::Zero) {
        if ($Show) {
            # 9 = SW_RESTORE，先恢复再挪回屏幕内
            [CdpKit.Native]::ShowWindow($gp.MainWindowHandle, 9) | Out-Null
            [CdpKit.Native]::SetWindowPos($gp.MainWindowHandle, [IntPtr]::Zero, 80, 80, 0, 0, 0x0001) | Out-Null
        } else {
            # 0 = SW_HIDE，再挪到屏幕外做双保险
            [CdpKit.Native]::ShowWindow($gp.MainWindowHandle, 0) | Out-Null
            [CdpKit.Native]::SetWindowPos($gp.MainWindowHandle, [IntPtr]::Zero, -32000, -32000, 0, 0, 0x0001) | Out-Null
        }
        $done++
    }
}

if ($Show) { Write-Output "shown=$done" } else { Write-Output "hidden=$done" }
