# Scan-Screenshots.ps1
#
# Catches up on matches you captured while the tracker wasn't running.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1"
#
# Looks through Overwatch's own screenshots folder and this app's copy of it,
# reads anything not already in the log, and leaves everything else alone. Safe
# to run as often as you like.
#
# Options:
#   -WhatIf    list what would be read, without reading or changing anything
#   -All       re-read everything, including screenshots already logged and
#              files previously found to hold no scoreboard. Worth doing after
#              correcting names in the dashboard - those names are in the
#              roster by then, so old garbled rows get recognised.
#   -Path      extra folders to look in, on top of the two defaults
#   -Fresh     start the log from scratch rather than merging into it
#
# Ordinary gameplay screenshots in Overwatch's folder are examined once, then
# recorded in data\scan-index.json and skipped from then on, so repeat scans
# stay quick.

[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string[]]$Path,
    [switch]$All,
    [switch]$Fresh
)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

# Start from the database's copy, so this never works from - or overwrites -
# an older version of edits made in the dashboard.
Sync-FromDatabase -MatchesPath $MatchesJsonPath -RosterPath $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases

$folders = @()
if ($Path) { $folders += $Path }
$folders += $OverwatchScreenshotsDir
$folders += $ScreenshotsDir

$missing = @($folders | Where-Object { $_ -and -not (Test-Path $_) })
$folders = @($folders | Where-Object { $_ -and (Test-Path $_) })
foreach ($m in $missing) { Write-Host "[!] Not found, skipping: $m" -ForegroundColor Yellow }
if ($folders.Count -eq 0) {
    Write-Host "[!] Nothing to scan. Check `$OverwatchScreenshotsDir in config.ps1." -ForegroundColor Red
    exit 1
}

Write-Host "Scanning:" -ForegroundColor Cyan
foreach ($f in $folders) { Write-Host "  $f" -ForegroundColor Cyan }
Write-Host ""

$scanIndexPath = Join-Path $DataDir "scan-index.json"
$scanIndex = if ($All) { @{} } else { Import-ScanIndex -Path $scanIndexPath }
$existing = if ($Fresh) { @() } else { Import-MatchLog -Path $MatchesJsonPath }

# A dry run needs neither the hero library nor the OCR engine, so answer
# straight away instead of spending several seconds loading them.
if ($WhatIfPreference) {
    $preview = Invoke-ScanFolders -Folders $folders -Roster @{} -HeroLibrary @() `
        -ScreenshotsDir $ScreenshotsDir -ExistingMatches $existing -ScanIndex $scanIndex -All:$All -ListOnly
    Write-Host "$($preview.Candidates) screenshot(s) found." -ForegroundColor Cyan
    Write-Host "  $($preview.AlreadyLogged) already in the log" -ForegroundColor DarkGray
    Write-Host "  $($preview.PreviouslyIgnored) previously checked and held no scoreboard" -ForegroundColor DarkGray
    Write-Host "  $($preview.ToRead) would be read now" -ForegroundColor $(if ($preview.ToRead) { "Green" } else { "DarkGray" })
    if ($preview.ToRead) { Write-Host "`nRun again without -WhatIf to import them." -ForegroundColor Cyan }
    exit 0
}

Write-Host "Loading hero reference library..." -ForegroundColor DarkGray
$heroLibrary = Initialize-HeroLibrary -HeroAssetsPath $HeroAssetsPath -HeroRoles $HeroRoles -HeroSamplesPath $HeroSamplesPath
$roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases
Write-Host "Roster holds $($roster.Count) known player(s).`n" -ForegroundColor DarkGray

$scan = Invoke-ScanFolders -Folders $folders -Roster $roster -HeroLibrary $heroLibrary `
    -ScreenshotsDir $ScreenshotsDir -ExistingMatches $existing -ScanIndex $scanIndex -All:$All

# Only rewrite the match log when something was actually read - with -Fresh
# and nothing to read, $scan.Matches is deliberately empty and writing it would
# wipe the log.
$logged = $scan.Matches
if ($scan.ToRead -gt 0) { Export-MatchLog -Matches $scan.Matches -Path $MatchesJsonPath }
else { $logged = Import-MatchLog -Path $MatchesJsonPath }

# The derived files are rewritten either way, so editing config.ps1 - renaming
# a tracked player, say - and running a scan is enough to reconcile everything,
# even when there are no new screenshots to read.
Export-Roster -Roster $roster -Path $RosterJsonPath
Export-ScanIndex -Index $scanIndex -Path $scanIndexPath
Export-DashboardData -Matches $logged -Roster $roster -TrackedPlayers $TrackedPlayers `
    -OwnerPlayer $OwnerPlayer -Path $DataJsPath

# Keep the dashboard's hero portraits in step with what's been played.
& "$PSScriptRoot\Import-Portraits.ps1" -Quiet

if ($scan.ToRead -eq 0) {
    Write-Host "Nothing new. $($scan.AlreadyLogged) screenshot(s) already logged, $($scan.PreviouslyIgnored) already known not to be scoreboards." -ForegroundColor Cyan
    Write-Host "Roster and dashboard data refreshed." -ForegroundColor DarkGray
    exit 0
}

Write-Host ""
Write-Host "Imported $($scan.Imported) match(es)." -ForegroundColor Green

# A long match can end up captured twice - after a round and again at the end -
# and because the scoreboard accumulates, the earlier shot is a partial copy
# that would be counted as a second game.
$repeats = @(Find-RepeatedMatches -Matches $logged | Where-Object { -not $_.Earlier.Excluded })
if ($repeats.Count) {
    Write-Host ""
    Write-Host "$($repeats.Count) capture(s) look like the same match photographed twice:" -ForegroundColor Yellow
    foreach ($r in $repeats) {
        Write-Host "  $($r.Map): $($r.Earlier.Id) then $($r.Later.Id) $($r.GapMinutes)min later, with every ally's stats higher in the second." -ForegroundColor DarkYellow
    }
    Write-Host "  Tick 'Don't count this match' on the earlier one in the dashboard to keep it out of the stats." -ForegroundColor DarkYellow
}
if ($scan.NoScoreboard) { Write-Host "$($scan.NoScoreboard) screenshot(s) held no scoreboard - they won't be checked again." -ForegroundColor DarkGray }
if ($scan.Failed) { Write-Host "$($scan.Failed) failed to read." -ForegroundColor Red }
Write-Host "Log now holds $(@($logged).Count) match(es). Open dashboard\index.html to view." -ForegroundColor Cyan
