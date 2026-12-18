# Apply-Corrections.ps1
#
# Takes the corrections you made in the dashboard and writes them back into
# the match log and the roster.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Apply-Corrections.ps1"
#
# The dashboard is a plain local page, so it can't write to disk itself - it
# keeps your edits in the browser and gives you a "Download corrections"
# button. This script picks that file up (from data\corrections.json, or the
# newest ow-corrections*.json in your Downloads folder) and applies it.
#
# Corrected names are added to the roster as *confirmed*, and the raw OCR text
# they replaced is stored as an alias. That is the part that compounds: after
# this runs, future captures recognise that player automatically.

[CmdletBinding()]
param([string]$CorrectionsPath)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

if (-not $CorrectionsPath) {
    $candidates = @()
    $local = Join-Path $DataDir "corrections.json"
    if (Test-Path $local) { $candidates += Get-Item $local }
    $downloads = Join-Path $env:USERPROFILE "Downloads"
    if (Test-Path $downloads) {
        $candidates += @(Get-ChildItem -Path $downloads -Filter "ow-corrections*.json" -File -ErrorAction SilentlyContinue)
    }
    if ($candidates.Count -eq 0) {
        Write-Host "[!] No corrections file found." -ForegroundColor Red
        Write-Host "    In the dashboard, make your edits and click 'Download corrections'," -ForegroundColor Red
        Write-Host "    then run this again (it looks in your Downloads folder and in data\)." -ForegroundColor Red
        exit 1
    }
    $CorrectionsPath = ($candidates | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}

Write-Host "Reading corrections from $CorrectionsPath"
$corrections = Get-Content $CorrectionsPath -Raw -Encoding UTF8 | ConvertFrom-Json

$allMatches = Import-MatchLog -Path $MatchesJsonPath
$roster = Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases

$byId = @{}
foreach ($m in $allMatches) { $byId[$m.Id] = $m }

$fieldCount = 0; $nameCount = 0
$heroSamples = @()

foreach ($entry in @($corrections.Matches)) {
    $match = $byId[$entry.Id]
    if (-not $match) { Write-Host "  [skip] unknown match $($entry.Id)" -ForegroundColor DarkYellow; continue }

    if ($null -ne $entry.Outcome) { $match.Outcome = $entry.Outcome; $fieldCount++ }
    if ($null -ne $entry.Excluded) {
        # Keeps the capture in the log and viewable, but out of every stat -
        # the clean way to drop a scoreboard that was photographed twice.
        $match | Add-Member -NotePropertyName Excluded -NotePropertyValue ([bool]$entry.Excluded) -Force
        $fieldCount++
    }
    if ($null -ne $entry.Map -and $entry.Map -ne "") {
        # Manual entries use the same saved map vocabulary as new OCR reads.
        # An entry that is not close to a known map is still kept verbatim so
        # it remains visible for a future map-list update.
        $match.Map = Resolve-CanonicalMapName ([string]$entry.Map)
        $fieldCount++
    }
    if ($null -ne $entry.DurationSeconds -and [int]$entry.DurationSeconds -ge 0) {
        $match.DurationSeconds = [int]$entry.DurationSeconds
        # Flagged so Repair-Durations.ps1 leaves a time you typed yourself
        # alone, the same way Repair-Heroes.ps1 respects a confirmed hero.
        $match | Add-Member -NotePropertyName DurationConfirmed -NotePropertyValue $true -Force
        $fieldCount++
    }

    foreach ($playerEdit in @($entry.Players)) {
        $player = $match.Players | Where-Object { $_.Slot -eq $playerEdit.Slot } | Select-Object -First 1
        if (-not $player) { continue }

        if ($playerEdit.Name -and $playerEdit.Name -ne $player.Name) {
            # Remember what OCR actually produced, so the same misread snaps
            # straight to this name next time.
            #
            # Take it from NameRaw rather than the displayed name: correcting a
            # row that was already corrected once would otherwise file the
            # previous (correct) name as an alias of the new one. That is how a
            # mistyped "asd" ended up owning the alias "CRABISBAD", which then
            # outranked CrabisBad himself.
            $alias = ConvertTo-BattleTag $(if ($player.NameRaw) { $player.NameRaw } else { $player.Name })
            Add-ConfirmedName -Roster $roster -Name $playerEdit.Name -Alias $alias
            $player.Name = $playerEdit.Name
            $nameCount++
        }
        if ($playerEdit.Hero -and $playerEdit.Hero -ne 'Unknown') {
            if ($playerEdit.Hero -ne $player.Hero) {
                # Keep the crop you just identified as a reference for that
                # hero. This is what stops the same misread recurring: the
                # reference art is framed differently from the scoreboard tile,
                # and for some heroes that gap loses the match outright, while
                # a crop from the game itself matches at a distance of 0.002.
                $heroSamples += [PSCustomObject]@{ Id = $match.Id; Slot = $playerEdit.Slot; Hero = $playerEdit.Hero }
            }
            $player.Hero = $playerEdit.Hero
            $player.HeroConfirmed = $true
            $fieldCount++
        }
        foreach ($stat in @("Elims", "Assists", "Deaths", "Damage", "Healing", "Mitigated")) {
            if ($null -ne $playerEdit.$stat) {
                $player.$stat = [int]$playerEdit.$stat
                $fieldCount++
                # Hand-entered values are no longer in doubt.
                $player.UnreadColumns = @($player.UnreadColumns | Where-Object { $_ -ne $stat })
                # ...and are never overwritten by Repair-Stats.ps1 or a re-scan.
                $confirmed = @(@($player.StatsConfirmed) | Where-Object { $_ }) + $stat | Select-Object -Unique
                $player | Add-Member -NotePropertyName StatsConfirmed -NotePropertyValue @($confirmed) -Force
            }
        }
        if ($playerEdit.Name -or $playerEdit.Hero) { $player.NameConfidence = "Confirmed" }
    }
}

# Names confirmed directly in the roster panel, without editing a match.
foreach ($entry in @($corrections.Roster)) {
    if (-not $entry.Name) { continue }
    Add-ConfirmedName -Roster $roster -Name $entry.Name -Alias (ConvertTo-BattleTag $entry.WasCalled)
    if ($entry.WasCalled -and $entry.WasCalled -ne $entry.Name) {
        # Retitle every recorded appearance of the old name.
        foreach ($m in $allMatches) {
            foreach ($p in $m.Players) { if ($p.Name -eq $entry.WasCalled) { $p.Name = $entry.Name; $nameCount++ } }
        }
        if ($roster.ContainsKey($entry.WasCalled) -and -not ($TrackedPlayers -contains $entry.WasCalled)) {
            $roster.Remove($entry.WasCalled)
        }
    }
}

# Save a portrait crop for each hero you corrected, so the matcher has a
# reference in the game's own framing next time.
$savedSamples = 0
foreach ($sample in $heroSamples) {
    $entry = $byId[$sample.Id]
    if (-not $entry) { continue }
    $path = Join-Path $ScreenshotsDir $entry.Screenshot
    if (-not (Test-Path $path)) { continue }

    $bitmap = Get-BitmapFromFile -Path $path
    try {
        $layout = Find-ScoreboardLayout -Bitmap $bitmap
        if (-not $layout) { continue }
        $folder = Join-Path $HeroSamplesPath ($sample.Hero.Replace(': ', '-').Replace(' ', '_'))
        # A handful of samples is all it takes - the same tile matches one at a
        # distance of ~0.002 - so cap them rather than accumulating a copy of
        # every row you ever correct.
        if ((Test-Path $folder) -and @(Get-ChildItem $folder -Filter *.png).Count -ge 8) { continue }
        New-Item -ItemType Directory -Force -Path $folder | Out-Null
        $target = Join-Path $folder ("{0}-slot{1}.png" -f [System.IO.Path]::GetFileNameWithoutExtension($entry.Screenshot), $sample.Slot)
        Save-PortraitCrop -Bitmap $bitmap -Rect $layout.Rows[$sample.Slot - 1].Portrait -Path $target
        $savedSamples++
    }
    catch { Write-Host "  [skip] couldn't save a $($sample.Hero) sample from $($entry.Screenshot): $_" -ForegroundColor DarkYellow }
    finally { $bitmap.Dispose() }
}

Export-MatchLog -Matches $allMatches -Path $MatchesJsonPath
Export-Roster -Roster $roster -Path $RosterJsonPath
Export-DashboardData -Matches $allMatches -Roster $roster -TrackedPlayers $TrackedPlayers `
    -OwnerPlayer $OwnerPlayer -Path $DataJsPath

Write-Host "Applied $nameCount name correction(s) and $fieldCount other field(s)." -ForegroundColor Green
if ($savedSamples) {
    Write-Host "Kept $savedSamples portrait sample(s) - that hero will be recognised from now on." -ForegroundColor Green
    Write-Host "Run capture\Repair-Heroes.ps1 to apply it to matches already logged." -ForegroundColor Cyan
}
Write-Host "Roster now holds $($roster.Count) player(s); refresh the dashboard to see the result." -ForegroundColor Cyan
