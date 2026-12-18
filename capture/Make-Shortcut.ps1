# Make-Shortcut.ps1
#
# Puts an "Overwatch Tracker" shortcut on the desktop (and in the Start menu)
# that starts the match tracker - "Start Tracker.cmd" in the repo root - so it
# can be launched with a double-click or pinned to the taskbar.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Make-Shortcut.ps1"
#
# Re-run it if the repo folder moves.

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root 'Start Tracker.cmd'
if (-not (Test-Path $launcher)) { Write-Host "[!] Not found: $launcher" -ForegroundColor Red; exit 1 }

$shell = New-Object -ComObject WScript.Shell
$places = @(
    [Environment]::GetFolderPath('Desktop'),
    (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs')
)
foreach ($dir in $places) {
    $path = Join-Path $dir 'Overwatch Tracker.lnk'
    $lnk = $shell.CreateShortcut($path)
    # Target cmd.exe rather than the .cmd itself: Windows won't offer
    # 'Pin to taskbar' for a shortcut that points straight at a batch file.
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $lnk.Arguments = '/c ""' + $launcher + '""'
    $lnk.WorkingDirectory = $root
    $lnk.Description = 'Start the Overwatch match tracker'
    # The tracker's own icon (assets\app\tracker.ico, made from the logo with
    # its baked-in checkerboard background removed); Windows' camera if missing.
    $icon = Join-Path $root 'assets\app\tracker.ico'
    $lnk.IconLocation = if (Test-Path $icon) { "$icon,0" } else { "$env:SystemRoot\System32\imageres.dll,68" }
    $lnk.Save()
    Write-Host "  shortcut: $path"
}
Write-Host 'Done. Double-click "Overwatch Tracker" on the desktop, or right-click it > Pin to taskbar.' -ForegroundColor Green
