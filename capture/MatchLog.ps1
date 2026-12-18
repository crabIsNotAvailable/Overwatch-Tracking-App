# MatchLog.ps1
#
# Processing a screenshot into the match log, and regenerating the file the
# dashboard reads. Shared by Track-Match.ps1 (live) and Import-Screenshots.ps1
# (re-reading captures you already have).

. "$PSScriptRoot\Read-Scoreboard.ps1"

function Import-MatchLog {
    <#
      .SYNOPSIS
      Reads the match log and emits one object per match.

      .DESCRIPTION
      The assignment to $parsed before wrapping is load-bearing. In PowerShell
      5.1, ConvertFrom-Json emits a JSON array as a *single* pipeline object,
      and @() around a pipeline does not unpack that - so returning
      "@($raw | ConvertFrom-Json)" handed callers one item containing every
      match. `$log = Import-MatchLog` still looked right, but
      `@(Import-MatchLog ... | Where-Object {...})` silently matched nothing,
      because the filter was testing the whole array as one object. Going via
      a variable makes @() see a real array and enumerate it.
    #>
    param([string]$Path)
    if (-not (Test-Path $Path)) { return @() }
    $raw = Get-Content $Path -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($raw)) { return @() }
    $parsed = $raw | ConvertFrom-Json
    @($parsed)
}

function Export-MatchLog {
    param([array]$Matches, [string]$Path)
    # Depth has to clear match -> Players -> player -> UnreadColumns.
    ConvertTo-Json -InputObject @($Matches) -Depth 8 | Set-Content -Path $Path -Encoding UTF8
}

# ---------------------------------------------------------------------------
# The database (Firestore)
# ---------------------------------------------------------------------------

# The dashboard reads from and writes to Firestore; capture\firebase\sync.mjs
# moves matches between it and data\matches.json. See that file for the rules
# - the short version is that pull brings your dashboard edits down, and push
# never overwrites a field you set by hand.
$script:SyncScript   = Join-Path $PSScriptRoot 'firebase\sync.mjs'
$script:SyncPending  = Join-Path (Split-Path $PSScriptRoot -Parent) 'data\sync-pending.json'
$script:NodeExe      = 'C:\Program Files\nodejs\node.exe'

function Invoke-Sync {
    param([string[]]$Arguments)
    if (-not (Test-Path $script:NodeExe)) { Write-Warning "Node isn't installed at $($script:NodeExe); the database was not updated."; return $false }
    $output = & $script:NodeExe $script:SyncScript @Arguments 2>&1
    # The Google auth library prints a deprecation notice on every run that
    # firebase-admin triggers, not this code; it says nothing about the sync.
    foreach ($line in $output) {
        if ("$line" -match "credentials. option is deprecated") { continue }
        Write-Host "  [database] $line" -ForegroundColor DarkGray
    }
    $LASTEXITCODE -eq 0
}

function Sync-FromDatabase {
    <#
      .SYNOPSIS
      Brings edits made in the dashboard down into data\matches.json, and learns
      from the names and heroes corrected there.

      .DESCRIPTION
      Run at the start of anything that re-reads screenshots, so it works from
      your edits rather than overwriting them. Two corrections also teach the
      reader, so the same mistake isn't made on the next capture:

        - a corrected name becomes a confirmed roster name, with the raw OCR
          text as its alias;
        - a corrected hero has that row's portrait saved as an in-game sample
          for the hero - which is what fixed Ana/Baptiste, Juno/Jetpack Cat and
          Domina, because a scoreboard tile matches another crop of itself far
          better than it matches the hero's artwork.
    #>
    param(
        [string]$MatchesPath, [string]$RosterPath, [string[]]$TrackedPlayers, $TrackedAliases,
        [string]$HeroSamplesPath = $HeroSamplesPath, [string]$ScreenshotsDir = $ScreenshotsDir
    )

    $before = @{}
    foreach ($m in @(Import-MatchLog -Path $MatchesPath)) {
        foreach ($p in $m.Players) { $before["$($m.Id)|$($p.Slot)"] = [PSCustomObject]@{ Name = $p.Name; Hero = $p.Hero } }
    }
    if (-not (Invoke-Sync -Arguments @('pull'))) {
        Write-Warning "Couldn't reach the database; carrying on with the local copy."
        return
    }

    $names = @(); $heroes = @()
    foreach ($m in @(Import-MatchLog -Path $MatchesPath)) {
        foreach ($p in $m.Players) {
            $was = $before["$($m.Id)|$($p.Slot)"]
            if ($p.NameConfirmed -and $p.NameRaw -and (-not $was -or $was.Name -ne $p.Name)) {
                $names += [PSCustomObject]@{ Name = $p.Name; Alias = (ConvertTo-BattleTag $p.NameRaw) }
            }
            if ($p.HeroConfirmed -and $p.Hero -and $p.Hero -ne 'Unknown' -and $was -and $was.Hero -ne $p.Hero) {
                $heroes += [PSCustomObject]@{ Match = $m; Slot = $p.Slot; Hero = $p.Hero }
            }
        }
    }

    if ($names.Count) {
        $roster = Import-Roster -Path $RosterPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedAliases
        foreach ($n in $names) { Add-ConfirmedName -Roster $roster -Name $n.Name -Alias $n.Alias }
        Export-Roster -Roster $roster -Path $RosterPath
        Write-Host "  [database] learned $($names.Count) corrected name(s) from the dashboard" -ForegroundColor DarkGray
    }

    $saved = 0
    foreach ($h in $heroes) {
        $path = Join-Path $ScreenshotsDir $h.Match.Screenshot
        if (-not (Test-Path $path)) { continue }
        $folder = Join-Path $HeroSamplesPath ($h.Hero.Replace(': ', '-').Replace(' ', '_'))
        # A handful is all it takes - a tile matches another crop of itself at
        # a distance of ~0.002 - so cap them rather than keeping a copy of
        # every row ever corrected.
        if ((Test-Path $folder) -and @(Get-ChildItem $folder -Filter *.png).Count -ge 8) { continue }
        $bitmap = Get-BitmapFromFile -Path $path
        try {
            $layout = Find-ScoreboardLayout -Bitmap $bitmap
            if (-not $layout -or $layout.Rows.Count -lt $h.Slot) { continue }
            New-Item -ItemType Directory -Force -Path $folder | Out-Null
            $target = Join-Path $folder ("{0}-slot{1}.png" -f [System.IO.Path]::GetFileNameWithoutExtension($h.Match.Screenshot), $h.Slot)
            Save-PortraitCrop -Bitmap $bitmap -Rect $layout.Rows[$h.Slot - 1].Portrait -Path $target
            $saved++
        }
        finally { $bitmap.Dispose() }
    }
    if ($saved) { Write-Host "  [database] saved $saved hero sample(s) from heroes corrected in the dashboard" -ForegroundColor DarkGray }
}

function Export-DashboardData {
    <#
      .SYNOPSIS
      Sends matches to the database the dashboard reads. With -Ids, only those
      matches; otherwise the whole log (only matches that changed are written).

      .DESCRIPTION
      Kept under its old name because every script that changes data already
      ends by calling it. It used to write dashboard\data.js; the dashboard now
      reads Firestore instead.

      A failed upload - offline, say - is not an error for the capture: the
      match is safe in the local log, its id goes into data\sync-pending.json,
      and the next push sends it along with whatever is new.
    #>
    param(
        [array]$Matches,
        [hashtable]$Roster,
        [string[]]$TrackedPlayers,
        [string]$OwnerPlayer,
        [string]$Path,
        [string[]]$Ids
    )

    # Who is tracked and who "me" is, for the database's meta/config document.
    $meta = Join-Path (Split-Path $PSScriptRoot -Parent) 'data\dashboard-meta.json'
    [PSCustomObject]@{ TrackedPlayers = @($TrackedPlayers); OwnerPlayer = $OwnerPlayer } |
        ConvertTo-Json | Set-Content -Path $meta -Encoding UTF8

    $pending = @(Read-SyncPending)
    $waiting = if ($Ids) { [string[]]@(@($Ids) + $pending | ForEach-Object { "$_".Trim() } | Where-Object { $_ } | Select-Object -Unique) } else { $null }
    $arguments = if ($Ids) { @('push') + $waiting } else { @('push', '--all') }

    if (Invoke-Sync -Arguments $arguments) {
        if (Test-Path $script:SyncPending) { Remove-Item $script:SyncPending }
    }
    else {
        if (-not $Ids) { $waiting = [string[]]@($Matches | ForEach-Object { "$($_.Id)" }) }
        Write-SyncPending -Ids $waiting
        Write-Warning "Couldn't reach the database; $($waiting.Count) match(es) will be sent with the next upload."
    }
}

function Read-SyncPending {
    <#
      .SYNOPSIS
      The ids of matches waiting to be uploaded, as a flat list of strings.

      .DESCRIPTION
      PowerShell 5.1's ConvertFrom-Json hands a JSON array back as ONE object,
      so @(... | ConvertFrom-Json) is an array holding an array - and writing
      that back nested each failed retry inside the last, as {value, Count}
      wrappers. This walks whatever is in the file, wrappers and all, and
      returns the plain ids, trimmed and de-duplicated.
    #>
    # Plain returns: callers wrap the result in @() themselves.
    if (-not (Test-Path $script:SyncPending)) { return }
    $parsed = Get-Content $script:SyncPending -Raw | ConvertFrom-Json
    $ids = New-Object System.Collections.Generic.List[string]
    $walk = {
        param($node)
        if ($null -eq $node) { return }
        if ($node -is [string]) { $t = $node.Trim(); if ($t) { $ids.Add($t) } }
        elseif ($node -is [System.Collections.IEnumerable]) { foreach ($item in $node) { & $walk $item } }
        elseif ($node.PSObject.Properties['value']) { & $walk $node.value }
    }
    & $walk $parsed
    return [string[]]@($ids | Select-Object -Unique)
}

function Write-SyncPending {
    param([string[]]$Ids)
    # -InputObject with a typed string array: always a flat JSON list, even
    # for a single id.
    ConvertTo-Json -InputObject ([string[]]@($Ids)) | Set-Content -Path $script:SyncPending -Encoding UTF8
}

function Invoke-PendingSync {
    <#
      .SYNOPSIS
      Retries the matches waiting in data\sync-pending.json, if any. Returns
      how many were sent (0 when there was nothing to send or it failed again).
    #>
    $pending = @(Read-SyncPending)
    if (-not $pending.Count) { return 0 }
    if (Invoke-Sync -Arguments (@('push') + $pending)) {
        Remove-Item $script:SyncPending -ErrorAction SilentlyContinue
        return $pending.Count
    }
    Write-SyncPending -Ids $pending   # rewritten flat, repairing an old nested file
    return 0
}

function Invoke-ProcessScreenshot {
    <#
      .SYNOPSIS
      Reads one screenshot and appends it to the log. Returns the new match,
      or $null if the screenshot wasn't a readable scoreboard.
    #>
    param(
        [string]$Path,
        [hashtable]$Roster,
        [array]$HeroLibrary,
        [string]$ScreenshotsDir,
        [switch]$SkipCopy
    )

    $fileName = Split-Path -Leaf $Path
    if (-not $SkipCopy) {
        Copy-Item -Path $Path -Destination (Join-Path $ScreenshotsDir $fileName) -Force
    }

    $bitmap = Get-BitmapFromFile -Path $Path
    try { $result = Read-Scoreboard -Bitmap $bitmap -Roster $Roster -HeroLibrary $HeroLibrary }
    finally { $bitmap.Dispose() }

    if (-not $result) { return $null }

    foreach ($player in $result.Players) {
        Add-RosterSighting -Roster $Roster -Name $player.Name -RawAlias $player.NameRaw -Matched $player.NameMatched
    }

    # Prefer the file's own timestamp: re-importing old screenshots should
    # place them when they were taken, not when they were imported.
    $takenAt = (Get-Item $Path).LastWriteTime

    [PSCustomObject]@{
        Id              = $fileName
        Timestamp       = $takenAt.ToString("o")
        Screenshot      = $fileName
        Map             = $result.Map
        DurationSeconds = $result.DurationSeconds
        Outcome         = $result.Outcome
        Players         = @($result.Players)
    }
}

function Merge-MatchIntoLog {
    # Matches are keyed by their screenshot filename, so re-reading a
    # screenshot updates its entry rather than duplicating it.
    param([array]$Matches, $Match)

    # Carry over decisions that came from you rather than from the image, so a
    # re-scan doesn't silently undo them.
    $previous = @($Matches | Where-Object { $_.Id -eq $Match.Id })[0]
    if ($previous -and $previous.Excluded) {
        $Match | Add-Member -NotePropertyName Excluded -NotePropertyValue $true -Force
    }
    if ($previous -and $previous.DurationConfirmed) {
        $Match.DurationSeconds = [int]$previous.DurationSeconds
        $Match | Add-Member -NotePropertyName DurationConfirmed -NotePropertyValue $true -Force
    }
    # A win/loss you set: the banner the reader goes by is often already gone,
    # or hidden in ranked, and 129 hand-set results were once lost this way.
    if ($previous -and $previous.OutcomeConfirmed) {
        $Match.Outcome = $previous.Outcome
        $Match | Add-Member -NotePropertyName OutcomeConfirmed -NotePropertyValue $true -Force
    }
    # Stats you typed, slot by slot - but only when the scoreboard still has
    # the same number of rows. A 6v6 match first logged as 5v5 had every row
    # in the wrong place, so its old slots don't describe the new ones.
    if ($previous -and @($previous.Players).Count -eq @($Match.Players).Count) {
        foreach ($old in $previous.Players) {
            $keep = @(@($old.StatsConfirmed) | Where-Object { $_ })
            if ($keep.Count -eq 0) { continue }
            $new = @($Match.Players | Where-Object { $_.Slot -eq $old.Slot })[0]
            if (-not $new) { continue }
            foreach ($stat in $keep) { $new.$stat = [int]$old.$stat }
            $new.UnreadColumns = @(@($new.UnreadColumns) | Where-Object { $_ -notin $keep })
            $new | Add-Member -NotePropertyName StatsConfirmed -NotePropertyValue @($keep) -Force
        }
    }

    $kept = @($Matches | Where-Object { $_.Id -ne $Match.Id })
    @($kept + $Match) | Sort-Object Timestamp
}

function Get-MapCompareKey {
    # Two captures of the same match can carry slightly different OCR of the
    # map banner - one had a trailing ";" - so compare on letters and digits
    # only, after snapping to the canonical map list where that is possible.
    param([string]$Text)
    if (-not $Text) { return "" }
    $name = if (Get-Command Resolve-CanonicalMapName -ErrorAction SilentlyContinue) {
        Resolve-CanonicalMapName $Text
    } else { Get-ShortMapName $Text }
    ($name -replace '[^A-Za-z0-9]', '').ToLowerInvariant()
}

function Find-RepeatedMatches {
    <#
      .SYNOPSIS
      Flags captures that look like the same match photographed twice.

      .DESCRIPTION
      A long competitive match can be captured more than once - after a round
      and again at the end - and the scoreboard accumulates, so the earlier
      shot is a partial copy of the later one. Counting both double-counts the
      match and drags every average toward the partial snapshot.

      The signature is: same map, same five allies, close together in time,
      and every single ally's elims/assists/deaths no lower in the later shot
      than the earlier one. Monotonic across all five is what separates this
      from two genuinely different games with the same group.
    #>
    param([array]$Matches, [int]$WithinMinutes = 30)

    $sorted = @($Matches | Sort-Object Timestamp)
    $groups = @()
    for ($i = 0; $i -lt $sorted.Count; $i++) {
        for ($j = $i + 1; $j -lt $sorted.Count; $j++) {
            $a = $sorted[$i]; $b = $sorted[$j]
            $gap = (([datetime]$b.Timestamp) - ([datetime]$a.Timestamp)).TotalMinutes
            if ($gap -gt $WithinMinutes) { break }

            $mapA = Get-MapCompareKey $a.Map; $mapB = Get-MapCompareKey $b.Map
            if (-not $mapA -or $mapA -ne $mapB) { continue }

            $alliesA = @($a.Players | Where-Object { $_.Team -eq 'Ally' } | Sort-Object Slot)
            $alliesB = @($b.Players | Where-Object { $_.Team -eq 'Ally' } | Sort-Object Slot)
            if ($alliesA.Count -lt 5 -or $alliesA.Count -ne $alliesB.Count) { continue }
            if ((@($alliesA.Name) -join '|') -ne (@($alliesB.Name) -join '|')) { continue }

            $monotonic = $true; $strictly = $false
            for ($k = 0; $k -lt $alliesA.Count; $k++) {
                foreach ($stat in @('Elims', 'Assists', 'Deaths', 'Damage')) {
                    if ([int]$alliesB[$k].$stat -lt [int]$alliesA[$k].$stat) { $monotonic = $false; break }
                    if ([int]$alliesB[$k].$stat -gt [int]$alliesA[$k].$stat) { $strictly = $true }
                }
                if (-not $monotonic) { break }
            }
            if ($monotonic -and $strictly) {
                $groups += [PSCustomObject]@{ Earlier = $a; Later = $b; GapMinutes = [Math]::Round($gap, 1); Map = $mapA }
            }
        }
    }
    , $groups
}

# ---------------------------------------------------------------------------
# Scanning folders for matches the tracker wasn't running for
# ---------------------------------------------------------------------------
#
# Overwatch's screenshots folder fills up with ordinary gameplay screenshots
# as well as scoreboards, and reading one takes a couple of seconds. Without a
# memory of what has already been looked at, every scan would re-examine every
# holiday snap in there. So files found not to contain a scoreboard are
# recorded and skipped next time.

function Get-ScanKey {
    # Name plus size, so replacing a file with a different one of the same
    # name gets it looked at again.
    param([System.IO.FileInfo]$File)
    "$($File.Name)|$($File.Length)"
}

function Import-ScanIndex {
    param([string]$Path)
    $index = @{}
    if (Test-Path $Path) {
        $raw = Get-Content $Path -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($entry in @($raw.Ignored)) {
            if ($entry.Key) { $index[$entry.Key] = $entry }
        }
    }
    $index
}

function Export-ScanIndex {
    param([hashtable]$Index, [string]$Path)
    [PSCustomObject]@{
        Comment = "Files checked and found to hold no readable scoreboard - ordinary gameplay screenshots, mostly. Listed so repeat scans skip them instead of spending a couple of seconds on each every time. Delete this file, or scan with -All, to have them all looked at again."
        Ignored = @($Index.Values | Sort-Object Key)
    } | ConvertTo-Json -Depth 4 | Set-Content -Path $Path -Encoding UTF8
}

function Invoke-ScanFolders {
    <#
      .SYNOPSIS
      Reads every screenshot in the given folders that isn't already logged,
      and returns the updated match log.

      .PARAMETER All
      Re-read everything, including screenshots already in the log and files
      previously found to hold no scoreboard.

      .PARAMETER ListOnly
      Report what would be read without reading or writing anything.
    #>
    param(
        [string[]]$Folders,
        [hashtable]$Roster,
        [array]$HeroLibrary,
        [string]$ScreenshotsDir,
        [array]$ExistingMatches,
        [hashtable]$ScanIndex,
        [switch]$All,
        [switch]$Quiet,
        [switch]$ListOnly
    )

    $logged = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($m in $ExistingMatches) { [void]$logged.Add($m.Id) }

    # Collect candidates across every folder, first occurrence of each
    # filename winning - the same capture usually exists both in Overwatch's
    # folder and in this app's copy of it.
    $seen = New-Object 'System.Collections.Generic.HashSet[string]'
    $candidates = @()
    foreach ($folder in $Folders) {
        if (-not $folder -or -not (Test-Path $folder)) { continue }
        $resolved = (Resolve-Path $folder).Path
        $isOwnCopy = $resolved -eq (Resolve-Path $ScreenshotsDir).Path
        foreach ($file in (Get-ChildItem -Path $resolved -File | Sort-Object LastWriteTime)) {
            if ($file.Extension -notin @(".jpg", ".jpeg", ".png")) { continue }
            if (-not $seen.Add($file.Name)) { continue }
            $candidates += [PSCustomObject]@{ File = $file; IsOwnCopy = $isOwnCopy }
        }
    }

    $todo = @()
    $alreadyLogged = 0; $previouslyIgnored = 0
    foreach ($candidate in $candidates) {
        if (-not $All) {
            if ($logged.Contains($candidate.File.Name)) { $alreadyLogged++; continue }
            if ($ScanIndex.ContainsKey((Get-ScanKey $candidate.File))) { $previouslyIgnored++; continue }
        }
        $todo += $candidate
    }

    $result = [PSCustomObject]@{
        Matches = $ExistingMatches; Imported = 0; NoScoreboard = 0; Failed = 0
        AlreadyLogged = $alreadyLogged; PreviouslyIgnored = $previouslyIgnored
        Candidates = $candidates.Count; ToRead = $todo.Count
    }
    if ($ListOnly -or $todo.Count -eq 0) { return $result }

    $matches = $ExistingMatches
    $n = 0
    foreach ($candidate in $todo) {
        $n++
        $file = $candidate.File
        $prefix = "  [$n/$($todo.Count)]"
        try {
            $match = Invoke-ProcessScreenshot -Path $file.FullName -Roster $Roster -HeroLibrary $HeroLibrary `
                -ScreenshotsDir $ScreenshotsDir -SkipCopy:$candidate.IsOwnCopy

            if (-not $match) {
                # Remember it so the next scan doesn't spend time on it again.
                $ScanIndex[(Get-ScanKey $file)] = [PSCustomObject]@{
                    Key = (Get-ScanKey $file); File = $file.Name
                    Reason = "no scoreboard"; Checked = (Get-Date).ToString("o")
                }
                $result.NoScoreboard++
                if (-not $Quiet) { Write-Host "$prefix not a scoreboard - $($file.Name)" -ForegroundColor DarkGray }
                continue
            }

            $matches = Merge-MatchIntoLog -Matches $matches -Match $match
            $result.Imported++
            $tracked = @($match.Players | Where-Object { $_.Name -in $TrackedPlayers } | ForEach-Object { $_.Name })
            Write-Host ("$prefix {0}  {1,-24} {2,-9} {3}" -f $file.LastWriteTime.ToString("dd MMM HH:mm"),
                (Get-ShortMapName $match.Map), $match.Outcome,
                $(if ($tracked) { $tracked -join ', ' } else { "" })) -ForegroundColor Green
        }
        catch {
            $ScanIndex[(Get-ScanKey $file)] = [PSCustomObject]@{
                Key = (Get-ScanKey $file); File = $file.Name
                Reason = "error: $_"; Checked = (Get-Date).ToString("o")
            }
            $result.Failed++
            Write-Host "$prefix failed - $($file.Name): $_" -ForegroundColor Red
        }
    }

    $result.Matches = $matches
    $result
}

function Get-ShortMapName {
    # "PUSH I NEW QUEEN STREET" -> "New Queen Street", for console output. OCR
    # reads the divider as a letter, so split on a lone separator with spaces
    # either side rather than on any I.
    param([string]$Text)
    if (-not $Text) { return "Unknown" }
    $parts = [regex]::Split($Text, '\s+[|Il1J]\s+')
    $segment = $parts[-1].Trim()
    if (-not $segment) { return "Unknown" }
    (Get-Culture).TextInfo.ToTitleCase($segment.ToLowerInvariant())
}
