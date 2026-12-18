# Track-Match.ps1
#
# Run this and leave it running while you play. Press Overwatch's own
# screenshot key (Settings > Controls > Miscellaneous > Screenshot) right
# after a match ends, while the scoreboard is up and the victory/defeat
# banner is still fading in behind it. This watches the folder Overwatch
# saves those screenshots to, reads every field off each new one, and appends
# the result to data/matches.json + regenerates the dashboard's data file.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Track-Match.ps1"
#
# On startup it first catches up on any screenshots taken while it wasn't
# running, so forgetting to start it doesn't lose those matches. Pass
# -NoCatchUp to skip that.
#
# To stop, close the window.

[CmdletBinding()]
param([switch]$NoCatchUp)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

# The tray icon (bottom right): shows it's running, the last match on hover,
# a notification per saved match, and show/hide window / stop in its menu.
# Any failure here just means no icon - the tracker itself carries on.
$TrayOn = $false
try {
    . "$PSScriptRoot\Tray.ps1"
    [TrackerTray]::Start((Join-Path $RootDir 'assets\app\tracker.ico'), 'Overwatch Tracker - starting...', $DashboardUrl)
    $TrayOn = $true
}
catch { Write-Host "[i] No tray icon this time: $($_.Exception.Message)" -ForegroundColor DarkGray }

function Wait-FileReady {
    # Overwatch may still be writing the file when the watcher sees it appear;
    # poll until it can be opened exclusively, meaning the write is finished.
    param([string]$Path, [int]$TimeoutMs = 5000)
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    while ($stopwatch.ElapsedMilliseconds -lt $TimeoutMs) {
        try {
            $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
            $stream.Close()
            return $true
        }
        catch [System.IO.IOException] { Start-Sleep -Milliseconds 200 }
    }
    return $false
}

# Edits made in the dashboard come down first: the hero library and roster
# below then include any heroes and names you corrected there, and a re-read
# never undoes your edits.
Sync-FromDatabase -MatchesPath $MatchesJsonPath -RosterPath $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases

# Matches that couldn't be uploaded last time (offline, or the database's
# daily quota ran out) go up now; if they still can't, the idle check in the
# main loop keeps trying every 15 minutes.
$sent = Invoke-PendingSync
if ($sent) { Write-Host "Uploaded $sent match(es) that were waiting from before." -ForegroundColor Green }

Write-Host "Loading hero reference library from $HeroAssetsPath ..."
$HeroLibrary = Initialize-HeroLibrary -HeroAssetsPath $HeroAssetsPath -HeroRoles $HeroRoles -HeroSamplesPath $HeroSamplesPath
Write-Host "Loaded $($HeroLibrary.Count) hero portraits."

$Roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases
Write-Host "Roster holds $($Roster.Count) known player(s)."

if (-not (Test-Path $OverwatchScreenshotsDir)) {
    Write-Host "[!] Screenshot folder not found: $OverwatchScreenshotsDir" -ForegroundColor Red
    Write-Host "    Update `$OverwatchScreenshotsDir in config.ps1 to match where Overwatch saves your screenshots." -ForegroundColor Red
    exit 1
}

# --- Catch up on anything captured while this wasn't running ----------------
$ScanIndexPath = Join-Path $DataDir "scan-index.json"
$ScanIndex = Import-ScanIndex -Path $ScanIndexPath

if (-not $NoCatchUp) {
    $existing = Import-MatchLog -Path $MatchesJsonPath
    $scan = Invoke-ScanFolders -Folders @($OverwatchScreenshotsDir, $ScreenshotsDir) -Roster $Roster `
        -HeroLibrary $HeroLibrary -ScreenshotsDir $ScreenshotsDir -ExistingMatches $existing `
        -ScanIndex $ScanIndex -Quiet

    if ($scan.ToRead -gt 0) {
        Write-Host "Catching up on $($scan.ToRead) screenshot(s) taken while the tracker wasn't running..." -ForegroundColor Cyan
        Export-MatchLog -Matches $scan.Matches -Path $MatchesJsonPath
        Export-Roster -Roster $Roster -Path $RosterJsonPath
        Export-ScanIndex -Index $ScanIndex -Path $ScanIndexPath
        Export-DashboardData -Matches $scan.Matches -Roster $Roster -TrackedPlayers $TrackedPlayers `
            -OwnerPlayer $OwnerPlayer -Path $DataJsPath
        & "$PSScriptRoot\Import-Portraits.ps1" -Quiet
        Write-Host "Caught up: $($scan.Imported) match(es) added." -ForegroundColor Green
    }
    else { Write-Host "Nothing missed - the log is up to date." -ForegroundColor DarkGray }
}

$SyncPendingPath = Join-Path $DataDir 'sync-pending.json'
$watcher = New-Object System.IO.FileSystemWatcher
$watcher.Path = $OverwatchScreenshotsDir
$watcher.Filter = "*.*"
$watcher.IncludeSubdirectories = $false

Write-Host ""
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host " Overwatch match tracker running." -ForegroundColor Cyan
Write-Host " Watching: $OverwatchScreenshotsDir" -ForegroundColor Cyan
Write-Host " Press your in-game screenshot key on the post-match scoreboard" -ForegroundColor Cyan
Write-Host " (while the victory/defeat banner is still fading in) to capture." -ForegroundColor Cyan
Write-Host " Close this window to stop." -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host ""
if ($TrayOn) { [TrackerTray]::SetStatus('Overwatch Tracker - running, waiting for a screenshot') }

try {
while ($true) {
    # Wakes when a screenshot appears, or every 15 minutes to retry uploads
    # that failed (it's asleep in between; with nothing waiting, a wake-up
    # does nothing at all).
    $change = $watcher.WaitForChanged([System.IO.WatcherChangeTypes]::Created, 15 * 60 * 1000)
    if ($change.TimedOut) {
        if (Test-Path $SyncPendingPath) {
            $sent = Invoke-PendingSync
            if ($sent) {
                Write-Host "Uploaded $sent match(es) that were waiting." -ForegroundColor Green
                if ($TrayOn) { [TrackerTray]::Notify('Overwatch Tracker', "Uploaded $sent match(es) that were waiting for the database.") }
            }
        }
        continue
    }

    $extension = [System.IO.Path]::GetExtension($change.Name).ToLowerInvariant()
    if ($extension -notin @(".jpg", ".jpeg", ".png")) { continue }

    $path = Join-Path $OverwatchScreenshotsDir $change.Name
    try {
        if (-not (Wait-FileReady -Path $path)) {
            Write-Host "[!] $($change.Name) never became readable - skipping." -ForegroundColor Yellow
            continue
        }

        $match = Invoke-ProcessScreenshot -Path $path -Roster $Roster -HeroLibrary $HeroLibrary -ScreenshotsDir $ScreenshotsDir
        if (-not $match) {
            Write-Host "[!] No scoreboard found in $($change.Name)." -ForegroundColor Yellow
            Write-Host "    Capture the post-match scoreboard, with both team panels on screen." -ForegroundColor Yellow
            continue
        }

        $allMatches = Merge-MatchIntoLog -Matches (Import-MatchLog -Path $MatchesJsonPath) -Match $match
        Export-MatchLog -Matches $allMatches -Path $MatchesJsonPath
        Export-Roster -Roster $Roster -Path $RosterJsonPath
        Export-DashboardData -Matches $allMatches -Roster $Roster -TrackedPlayers $TrackedPlayers `
            -OwnerPlayer $OwnerPlayer -Path $DataJsPath -Ids $match.Id
        & "$PSScriptRoot\Import-Portraits.ps1" -Quiet

        # Anything the reader wasn't sure about, so it can be fixed in the
        # dashboard rather than quietly skewing the stats.
        $shaky = @($match.Players | Where-Object { $_.NameConfidence -in @("Low", "None") })
        $unread = @($match.Players | Where-Object { $_.UnreadColumns.Count -gt 0 })

        [System.Media.SystemSounds]::Asterisk.Play()
        Write-Host "[OK] $($change.Name)" -ForegroundColor Green
        Write-Host "     map: $($match.Map)  outcome: $($match.Outcome)  length: $([TimeSpan]::FromSeconds($match.DurationSeconds).ToString('m\:ss'))" -ForegroundColor Green
        foreach ($p in $match.Players | Where-Object { $_.Name -in $TrackedPlayers }) {
            Write-Host "     $($p.Name) on $($p.Hero): $($p.Elims)/$($p.Assists)/$($p.Deaths), $($p.Damage) dmg" -ForegroundColor Green
        }
        if ($shaky.Count) {
            Write-Host "     $($shaky.Count) name(s) unrecognised - name them in the dashboard and they'll stick." -ForegroundColor DarkYellow
        }
        if ($unread.Count) {
            Write-Host "     $($unread.Count) row(s) had a stat that couldn't be read - flagged in the dashboard." -ForegroundColor DarkYellow
        }

        if ($TrayOn) {
            $mapName = ($match.Map -split '\|')[-1].Trim()
            $result = switch ($match.Outcome) { 'AllyWin' { 'Victory' } 'EnemyWin' { 'Defeat' } default { 'result unknown' } }
            $lines = @($match.Players | Where-Object { $_.Name -in $TrackedPlayers } |
                ForEach-Object { "$($_.Name) on $($_.Hero): $($_.Elims)/$($_.Assists)/$($_.Deaths)" })
            [TrackerTray]::SetStatus("Overwatch Tracker - last: $mapName, $result")
            [TrackerTray]::Notify("Match saved: $mapName - $result", ($lines -join "`n"))
        }
    }
    catch {
        Write-Host "[!] Failed to process $($change.Name): $_" -ForegroundColor Red
        if ($TrayOn) { [TrackerTray]::Notify('Overwatch Tracker', "Couldn't read $($change.Name) - see the tracker window.") }
    }
}
}
finally {
    # Stopping for any reason: bring a hidden window back (it may hold the
    # error) and take the icon down.
    if ($TrayOn) { [TrackerTray]::ShowConsole(); [TrackerTray]::Remove() }
}
