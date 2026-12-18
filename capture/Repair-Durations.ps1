# Repair-Durations.ps1
#
# Re-reads only the match length for every logged match, leaving names, stats,
# map, outcome and heroes exactly as they are.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Repair-Durations.ps1"
#
# The clock is read from the HUD, where the digits are orange and the "TIME:"
# label beside them is white. The original reader upscaled the crop and let
# OCR see both, which produced nothing at all on 122 of 221 captures. Reading
# the orange channel alone drops the label and fixes it. Run this once to
# backfill the matches that were logged before that change.
#
# Like Repair-Heroes.ps1, this exists instead of "Scan-Screenshots.ps1 -All"
# because a full re-read would re-derive player names too, and those have been
# corrected by hand.
#
# Options:
#   -WhatIf   report what would change without writing anything
#   -Force    re-read every match, not just the ones with no length recorded
#             (times you typed in the dashboard yourself are still kept)

[CmdletBinding(SupportsShouldProcess = $true)]
param([switch]$Force)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

# Start from the database's copy, so this never works from - or overwrites -
# an older version of edits made in the dashboard.
Sync-FromDatabase -MatchesPath $MatchesJsonPath -RosterPath $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases

$matchesToFix = @(Import-MatchLog -Path $MatchesJsonPath)
if ($matchesToFix.Count -eq 0) { Write-Host "No matches logged yet." -ForegroundColor Yellow; exit 0 }

$filled = 0; $changed = 0; $stillBlank = 0; $skipped = 0; $missing = 0
$n = 0

foreach ($match in $matchesToFix) {
    $n++
    $had = if ($null -ne $match.DurationSeconds) { [int]$match.DurationSeconds } else { 0 }

    # A length you typed yourself always wins. Without -Force, a match that
    # already has a plausible length is left alone too: the old reader was
    # never wrong when it read anything, only silent.
    if ($match.DurationConfirmed) { $skipped++; continue }
    if ($had -gt 0 -and -not $Force) { $skipped++; continue }

    $path = Join-Path $ScreenshotsDir $match.Screenshot
    if (-not (Test-Path $path)) { $missing++; continue }

    $bitmap = Get-BitmapFromFile -Path $path
    try {
        $layout = Find-ScoreboardLayout -Bitmap $bitmap
        if (-not $layout) { $missing++; continue }
        $read = Read-MatchClock -Bitmap $bitmap -Rect $layout.ClockRect
    }
    finally { $bitmap.Dispose() }

    if ($read -eq 0) { $stillBlank++; continue }
    if ($read -eq $had) { continue }

    $label = "{0} {1}" -f (Get-ShortMapName $match.Map), ([datetime]$match.Timestamp).ToString('yyyy-MM-dd HH:mm')
    if ($had -eq 0) {
        $filled++
        Write-Host ("  {0,-34} -> {1}" -f $label, [TimeSpan]::FromSeconds($read).ToString('m\:ss')) -ForegroundColor DarkGray
    }
    else {
        $changed++
        Write-Host ("  {0,-34}    {1} -> {2}" -f $label,
            [TimeSpan]::FromSeconds($had).ToString('m\:ss'),
            [TimeSpan]::FromSeconds($read).ToString('m\:ss')) -ForegroundColor DarkYellow
    }

    if (-not $WhatIfPreference) { $match.DurationSeconds = $read }
}

$withLength = @($matchesToFix | Where-Object { [int]$_.DurationSeconds -gt 0 }).Count
Write-Host "`n$filled match(es) given a length, $changed corrected." -ForegroundColor Cyan
if ($skipped)     { Write-Host "$skipped already had one." -ForegroundColor DarkGray }
if ($stillBlank)  { Write-Host "$stillBlank clock(s) still unreadable." -ForegroundColor DarkYellow }
if ($missing)     { Write-Host "$missing capture(s) skipped - screenshot missing or unreadable." -ForegroundColor DarkYellow }
Write-Host ("{0} of {1} matches now have a length." -f $withLength, $matchesToFix.Count) -ForegroundColor Cyan

if ($WhatIfPreference) {
    Write-Host "`nNothing written. Run again without -WhatIf to apply." -ForegroundColor Cyan
    exit 0
}
Export-MatchLog -Matches $matchesToFix -Path $MatchesJsonPath
$roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases
Export-DashboardData -Matches $matchesToFix -Roster $roster -TrackedPlayers $TrackedPlayers `
    -OwnerPlayer $OwnerPlayer -Path $DataJsPath

Write-Host "`nSaved. Refresh the dashboard to see it." -ForegroundColor Green
