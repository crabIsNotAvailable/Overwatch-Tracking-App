# Repair-Stats.ps1
#
# Re-reads the six stat columns for every logged match with the digit
# recogniser, leaving names, heroes, map, length and outcome exactly as they
# are.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Repair-Stats.ps1" -WhatIf
#   powershell -ExecutionPolicy Bypass -File "capture\Repair-Stats.ps1"
#
# Like Repair-Heroes.ps1 and Repair-Durations.ps1, this exists instead of
# "Scan-Screenshots.ps1 -All" because a full re-read would re-derive player
# names too, and those have been corrected by hand.
#
# A stat you typed in the dashboard is never touched (the dashboard
# records them as StatsConfirmed).
#
# One exception to "stats only": a match whose scoreboard has a different
# number of rows from its log entry - a 6v6 match logged when the layout
# assumed five a side - had every field read from the wrong place, so it is
# re-read in full and listed at the end for you to check.
#
# The log is backed up to data\matches.before-stats-repair.json first.
#
# Options:
#   -WhatIf   report what would change without writing anything

[CmdletBinding(SupportsShouldProcess = $true)]
param()

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

# Start from the database's copy, so this never works from - or overwrites -
# an older version of edits made in the dashboard.
Sync-FromDatabase -MatchesPath $MatchesJsonPath -RosterPath $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases

$templates = Import-DigitTemplates
if (-not $templates) { throw "assets\digit-templates.json is missing. Run capture\Build-DigitTemplates.ps1 first." }

$log = @(Import-MatchLog -Path $MatchesJsonPath)
if ($log.Count -eq 0) { Write-Host "No matches logged yet." -ForegroundColor Yellow; exit 0 }

$stats = @('Elims', 'Assists', 'Deaths', 'Damage', 'Healing', 'Mitigated')

# Before/after picture of the problems this is meant to fix.
function Get-Symptoms($MatchList) {
    $rows = @($MatchList | Where-Object { -not $_.Excluded } | ForEach-Object { $_.Players })
    [PSCustomObject]@{
        Rows       = $rows.Count
        Unread     = @($rows | ForEach-Object { @($_.UnreadColumns) } | Where-Object { $_ }).Count
        ZeroDeaths = @($rows | Where-Object { [int]$_.Deaths -eq 0 }).Count
        Absurd     = @($rows | Where-Object { [int]$_.Elims -gt 80 -or [int]$_.Assists -gt 80 -or [int]$_.Deaths -gt 60 -or
                                              [int]$_.Damage -gt 60000 -or [int]$_.Healing -gt 60000 -or [int]$_.Mitigated -gt 80000 }).Count
    }
}
$before = Get-Symptoms $log

$changed = @{}; foreach ($s in $stats) { $changed[$s] = 0 }
$protected = 0; $missing = 0; $n = 0
$fullReread = New-Object 'System.Collections.Generic.List[object]'
$heroLibrary = $null; $roster = $null

foreach ($match in @($log)) {
    $n++
    $path = Join-Path $ScreenshotsDir $match.Screenshot
    if (-not (Test-Path $path)) { $missing++; continue }

    $bitmap = Get-BitmapFromFile -Path $path
    try {
        $layout = Find-ScoreboardLayout -Bitmap $bitmap
        if (-not $layout) { $missing++; continue }

        if ($layout.Rows.Count -ne @($match.Players).Count) {
            $fullReread.Add([PSCustomObject]@{ Match = $match; Rows = $layout.Rows.Count })
            continue
        }

        $read = Read-AllStatsFromDigits -Bitmap $bitmap -Layout $layout -Templates $templates
        foreach ($player in $match.Players) {
            $cells = $read[$player.Slot - 1]
            $mine = @(@($player.StatsConfirmed) | Where-Object { $_ })
            foreach ($s in $stats) {
                if ($s -in $mine) { $protected++; continue }
                if ([int]$player.$s -ne [int]$cells.Stats[$s]) {
                    $changed[$s]++
                    if (-not $WhatIfPreference) { $player.$s = [int]$cells.Stats[$s] }
                }
            }
            if (-not $WhatIfPreference) {
                $player.UnreadColumns = @(@($cells.Unread) | Where-Object { $_ -notin $mine })
            }
        }
    }
    finally { $bitmap.Dispose() }

    if ($n % 50 -eq 0) { Write-Host "  ...$n of $($log.Count)" -ForegroundColor DarkGray }
}

# The handful whose row count was wrong get the whole scoreboard re-read.
if ($fullReread.Count -and -not $WhatIfPreference) {
    Write-Host "Re-reading $($fullReread.Count) match(es) in full..." -ForegroundColor DarkGray
    $heroLibrary = Initialize-HeroLibrary -HeroAssetsPath $HeroAssetsPath -HeroRoles $HeroRoles -HeroSamplesPath $HeroSamplesPath
    $roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases
    foreach ($item in $fullReread) {
        $old = $item.Match
        $new = Invoke-ProcessScreenshot -Path (Join-Path $ScreenshotsDir $old.Screenshot) -Roster $roster `
            -HeroLibrary $heroLibrary -ScreenshotsDir $ScreenshotsDir -SkipCopy
        if (-not $new) { continue }
        # When it was taken, and anything you set by hand, stay as they were.
        $new.Timestamp = $old.Timestamp
        if ($old.Map) { $new.Map = $old.Map }
        $log = @(Merge-MatchIntoLog -Matches $log -Match $new)
    }
}

$after = Get-Symptoms $log

Write-Host "`nCells changed:" -ForegroundColor Cyan
foreach ($s in $stats) { Write-Host ("  {0,-10} {1,5}" -f $s, $changed[$s]) }
if ($protected) { Write-Host "$protected cell(s) left alone because you typed them." -ForegroundColor DarkGray }
if ($missing) { Write-Host "$missing capture(s) skipped - screenshot missing or unreadable." -ForegroundColor DarkYellow }

Write-Host "`n                      before   after" -ForegroundColor Cyan
if ($WhatIfPreference) { Write-Host "  (after is not computed with -WhatIf)" -ForegroundColor DarkGray }
else {
    Write-Host ("  cells flagged unread {0,7} {1,7}" -f $before.Unread, $after.Unread)
    Write-Host ("  rows with 0 deaths   {0,7} {1,7}" -f $before.ZeroDeaths, $after.ZeroDeaths)
    Write-Host ("  impossible values    {0,7} {1,7}" -f $before.Absurd, $after.Absurd)
}

if ($fullReread.Count) {
    Write-Host "`n$($fullReread.Count) match(es) had the wrong number of rows in the log and $(if ($WhatIfPreference) { 'would be' } else { 'were' }) re-read in full." -ForegroundColor Yellow
    Write-Host "Their names and heroes were read from the wrong rows before, so check them in the dashboard:" -ForegroundColor Yellow
    foreach ($item in $fullReread) {
        Write-Host ("  {0}  {1}  ({2} rows, log had {3})" -f $item.Match.Screenshot, (Get-ShortMapName $item.Match.Map), $item.Rows, @($item.Match.Players).Count) -ForegroundColor DarkYellow
    }
}

if ($WhatIfPreference) {
    Write-Host "`nNothing written. Run again without -WhatIf to apply." -ForegroundColor Cyan
    exit 0
}

$backup = Join-Path (Split-Path $MatchesJsonPath -Parent) 'matches.before-stats-repair.json'
if (-not (Test-Path $backup)) { Copy-Item $MatchesJsonPath $backup }
Export-MatchLog -Matches $log -Path $MatchesJsonPath
if (-not $roster) { $roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases }
else { Export-Roster -Roster $roster -Path $RosterJsonPath }
Export-DashboardData -Matches $log -Roster $roster -TrackedPlayers $TrackedPlayers -OwnerPlayer $OwnerPlayer -Path $DataJsPath
if ($fullReread.Count) { & "$PSScriptRoot\Import-Portraits.ps1" -Quiet }

Write-Host "`nSaved (previous log kept as $(Split-Path $backup -Leaf)). Refresh the dashboard to see it." -ForegroundColor Green
