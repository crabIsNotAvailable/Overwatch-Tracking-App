# Repair-Heroes.ps1
#
# Re-reads only the hero for every logged match, leaving names, stats, map,
# duration and outcome exactly as they are.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Repair-Heroes.ps1"
#
# Use this after adding portrait samples (Import-HeroSamples.ps1, or a hero
# correction in the dashboard) so matches already logged get the benefit. It
# exists instead of "Scan-Screenshots.ps1 -All" because a full re-read would
# re-derive player names too, and those have been corrected by hand.
#
# Rows whose hero you set yourself are left alone.
#
# Options:
#   -WhatIf   report what would change without writing anything
#   -Force    re-read even rows whose hero was confirmed by hand

[CmdletBinding(SupportsShouldProcess = $true)]
param([switch]$Force)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

# Start from the database's copy, so this never works from - or overwrites -
# an older version of edits made in the dashboard.
Sync-FromDatabase -MatchesPath $MatchesJsonPath -RosterPath $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases

$matchesToFix = @(Import-MatchLog -Path $MatchesJsonPath)
if ($matchesToFix.Count -eq 0) { Write-Host "No matches logged yet." -ForegroundColor Yellow; exit 0 }

Write-Host "Loading hero reference library..." -ForegroundColor DarkGray
$heroLibrary = Initialize-HeroLibrary -HeroAssetsPath $HeroAssetsPath -HeroRoles $HeroRoles -HeroSamplesPath $HeroSamplesPath
$samples = if (Test-Path $HeroSamplesPath) { @(Get-ChildItem $HeroSamplesPath -Directory).Count } else { 0 }
Write-Host "$($heroLibrary.Count) references, covering $samples hero(es) with in-game samples.`n" -ForegroundColor DarkGray

$changes = @{}
$changed = 0; $rows = 0; $skippedConfirmed = 0; $missing = 0
$n = 0

foreach ($match in $matchesToFix) {
    $n++
    $path = Join-Path $ScreenshotsDir $match.Screenshot
    if (-not (Test-Path $path)) { $missing++; continue }

    $bitmap = Get-BitmapFromFile -Path $path
    try {
        $layout = Find-ScoreboardLayout -Bitmap $bitmap
        if (-not $layout) { $missing++; continue }

        foreach ($player in $match.Players) {
            if ($player.HeroConfirmed -and -not $Force) { $skippedConfirmed++; continue }
            $rows++

            $row = $layout.Rows[$player.Slot - 1]
            $role = Get-RoleFromRegion -Bitmap $bitmap -Rect $row.Role
            $result = Get-HeroFromRegion -Bitmap $bitmap -Rect $row.Portrait -Library $heroLibrary -Role $role
            if ($result.Hero -eq $player.Hero) { continue }

            $key = "$($player.Hero) -> $($result.Hero)"
            if (-not $changes.ContainsKey($key)) { $changes[$key] = 0 }
            $changes[$key]++
            $changed++

            if (-not $WhatIfPreference) {
                $player.Hero = $result.Hero
                $player.HeroDistance = [Math]::Round($result.Distance, 3)
            }
        }
    }
    finally { $bitmap.Dispose() }

    if ($n % 25 -eq 0) { Write-Host "  ...$n of $($matchesToFix.Count)" -ForegroundColor DarkGray }
}

Write-Host "`n$rows row(s) re-read, $changed changed." -ForegroundColor Cyan
if ($skippedConfirmed) { Write-Host "$skippedConfirmed row(s) left alone because you set the hero yourself." -ForegroundColor DarkGray }
if ($missing) { Write-Host "$missing capture(s) skipped - screenshot missing or unreadable." -ForegroundColor DarkYellow }

if ($changes.Count) {
    Write-Host "`nchanges:" -ForegroundColor Cyan
    $changes.GetEnumerator() | Sort-Object Value -Descending |
        ForEach-Object { Write-Host ("  {0,-34} x{1}" -f $_.Key, $_.Value) }
}


# Heroes still matched on artwork alone are where this goes wrong: the
# artwork is framed differently from the scoreboard tile, and a hero whose
# artwork aligns badly loses to one whose aligns loosely. Ana lost 101 rows to
# Baptiste that way. Listing the exposed ones by volume shows where a single
# correction buys the most.
$sampled = @{}
if (Test-Path $HeroSamplesPath) {
    foreach ($folder in (Get-ChildItem $HeroSamplesPath -Directory)) {
        $sampled[$folder.Name.Replace('_', ' ').Replace('-', ': ')] = $true
    }
}
$exposed = @{}
foreach ($match in $matchesToFix) {
    if ($match.Excluded) { continue }
    foreach ($player in $match.Players) {
        if ($player.Name -notin $TrackedPlayers) { continue }
        if (-not $player.Hero -or $player.Hero -eq 'Unknown' -or $sampled.ContainsKey($player.Hero)) { continue }
        if (-not $exposed.ContainsKey($player.Hero)) { $exposed[$player.Hero] = 0 }
        $exposed[$player.Hero]++
    }
}
if ($exposed.Count) {
    Write-Host "`nStill matched on artwork alone, for the players you track:" -ForegroundColor Yellow
    $exposed.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 |
        ForEach-Object { Write-Host ("  {0,-16} {1,4} row(s)" -f $_.Key, $_.Value) -ForegroundColor DarkYellow }
    Write-Host "  Correct one row of each in the dashboard and it is fixed for good." -ForegroundColor DarkYellow
}

if ($WhatIfPreference) {
    Write-Host "`nNothing written. Run again without -WhatIf to apply." -ForegroundColor Cyan
    exit 0
}
Export-MatchLog -Matches $matchesToFix -Path $MatchesJsonPath
$roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases
Export-DashboardData -Matches $matchesToFix -Roster $roster -TrackedPlayers $TrackedPlayers `
    -OwnerPlayer $OwnerPlayer -Path $DataJsPath
& "$PSScriptRoot\Import-Portraits.ps1" -Quiet

Write-Host "`nSaved. Refresh the dashboard to see it." -ForegroundColor Green
