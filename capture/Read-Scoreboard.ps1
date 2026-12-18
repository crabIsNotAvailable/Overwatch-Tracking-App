# Read-Scoreboard.ps1
#
# Turns one screenshot into one match record. Shared by Track-Match.ps1 (live
# watching), Import-Screenshots.ps1 (re-reading old captures) and
# Test-Accuracy.ps1 (measuring how well it does).

. "$PSScriptRoot\Layout.ps1"
. "$PSScriptRoot\Ocr-Regions.ps1"
. "$PSScriptRoot\HeroMatch.ps1"
. "$PSScriptRoot\Roster.ps1"

function Read-Scoreboard {
    <#
      .SYNOPSIS
      Reads every field off a post-match scoreboard screenshot.

      .OUTPUTS
      A match object, or $null if no scoreboard could be located (wrong screen
      captured, or the game was in a state this doesn't understand).
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [hashtable]$Roster,
        [array]$HeroLibrary
    )

    $layout = Find-ScoreboardLayout -Bitmap $Bitmap
    if (-not $layout) { return $null }

    $map = Resolve-CanonicalMapName (Get-TextFromRegion -Bitmap $Bitmap -Rect $layout.MapRect -Scale 3)
    $duration = Read-MatchClock -Bitmap $Bitmap -Rect $layout.ClockRect
    $outcome = Read-Outcome -Bitmap $Bitmap -Rect $layout.OutcomeRect

    # Stats are read by recognising the digits directly (Digits.ps1). On 288
    # held-out captures it disagreed with the old OCR reading on 68 cells and
    # was right on all 68, and read 1,126 of the 1,127 cells OCR had left
    # blank. The OCR column reader stays only as a fallback for a missing
    # templates file.
    $digitTemplates = Import-DigitTemplates
    $statsByRow = if ($digitTemplates) {
        Read-AllStatsFromDigits -Bitmap $Bitmap -Layout $layout -Templates $digitTemplates
    }
    else {
        Write-Warning "assets\digit-templates.json is missing - falling back to OCR for stats. Run capture\Build-DigitTemplates.ps1."
        Read-AllStats -Bitmap $Bitmap -Columns $layout.Columns -Rows $layout.Rows -Scale $layout.Scale
    }

    # Names are resolved for the whole scoreboard together, so every row is
    # forced to be a different person.
    $candidatesPerRow = New-Object System.Collections.Generic.List[string[]]
    foreach ($row in $layout.Rows) {
        $candidatesPerRow.Add((Get-NameCandidates -Bitmap $Bitmap -Rect $row.Name))
    }
    # $TrackedPlayersAlwaysAlly comes from config.ps1; absent it, the
    # constraint is simply off.
    $resolvedNames = Resolve-ScoreboardNames -CandidatesPerRow $candidatesPerRow -Roster $Roster `
        -Teams @($layout.Rows | ForEach-Object { $_.Team }) `
        -TrackedAlwaysAlly ([bool]$TrackedPlayersAlwaysAlly)

    # The panel on the right prints the capturing player's own hero as text.
    # That beats matching their portrait, so read it once and use it for
    # whichever row turns out to be theirs.
    $ownHero = Read-OwnHeroFromPanel -Bitmap $Bitmap -HeroNames @($HeroRoles.Keys | ForEach-Object { $HeroRoles[$_] })

    $players = @()
    for ($i = 0; $i -lt $layout.Rows.Count; $i++) {
        $row = $layout.Rows[$i]
        $stats = $statsByRow[$i]
        $resolved = $resolvedNames[$i]

        $role = Get-RoleFromRegion -Bitmap $Bitmap -Rect $row.Role
        $heroResult = Get-HeroFromRegion -Bitmap $Bitmap -Rect $row.Portrait -Library $HeroLibrary -Role $role

        # For the capturing player's own row, the panel text wins: it is a word
        # from a 53-name vocabulary rather than a picture, and on 95 held-out
        # rows it agreed with the portrait match every time the portrait was
        # right - and is available when the portrait is not.
        $heroFromText = $false
        if ($OwnerPlayer -and $resolved.Name -eq $OwnerPlayer -and $ownHero -and $ownHero.Hero -ne 'Unknown') {
            $heroResult = [PSCustomObject]@{ Hero = $ownHero.Hero; Distance = 0.0; Margin = 0.0 }
            $heroFromText = $true
        }

        # A row whose name could not be read is still a real player with real
        # stats. The old version dropped the whole row, silently losing up to
        # half the scoreboard; record it under a placeholder instead so it can
        # be named in the dashboard later.
        $name = $resolved.Name
        if (-not $name) { $name = "$($row.Team) $(($i % $layout.TeamSize) + 1)" }

        $players += [PSCustomObject]@{
            Slot           = $i + 1
            Name           = $name
            Team           = $row.Team
            Role           = $role
            Hero           = $heroResult.Hero
            HeroFromPanel  = $heroFromText
            Elims          = $stats.Stats.Elims
            Assists        = $stats.Stats.Assists
            Deaths         = $stats.Stats.Deaths
            Damage         = $stats.Stats.Damage
            Healing        = $stats.Stats.Healing
            Mitigated      = $stats.Stats.Mitigated
            NameConfidence = $resolved.Confidence
            NameMatched    = $resolved.Matched
            NameRaw        = $resolved.Raw
            HeroDistance   = [Math]::Round($heroResult.Distance, 3)
            # Columns that held a value OCR couldn't read, so the dashboard can
            # flag them rather than presenting a wrong zero as fact.
            UnreadColumns  = @($stats.Unread)
        }
    }

    [PSCustomObject]@{
        Map             = $map
        DurationSeconds = $duration
        Outcome         = $outcome
        Players         = @($players)
        Layout          = [PSCustomObject]@{
            TableLeft = $layout.TableLeft; TableRight = $layout.TableRight
            Width = $Bitmap.Width; Height = $Bitmap.Height
        }
    }
}

function Read-MatchClock {
    <#
      .SYNOPSIS
      Reads the HUD match clock and returns it in seconds, or 0.

      .DESCRIPTION
      The digits are orange while the "TIME:" label beside them is white, so
      isolating orange throws the label away and leaves the OCR engine nothing
      but the number. That one change is most of the reliability: over twelve
      captures whose clock was legible by eye, a plain upscale read 2 and
      orange isolation read all 12, with no variant ever producing a wrong
      answer.

      Every variant is read and they vote: the most common plausible reading
      wins, and only if at least two variants agree on it. This used to be a
      ladder that took the first plausible reading, and across 586 clocks that
      was wrong four times - twice because the first variant was the odd one
      out (6:00 for 6:04, 8:29 for 6:29) and twice because a lone fallback
      reading was trusted (1:48 for 16:48, 2:57 for 4:57). A wrong length
      quietly inflates every per-10-minute figure for that match; a blank one
      is just left out and can be typed in. The vote got all 15 of the
      contested clocks with an agreed reading right.

      Anything outside 30 seconds to 45 minutes, or with 60 or more seconds,
      is a misread rather than a match length, so it never gets a vote.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [System.Drawing.Rectangle]$Rect)

    $votes = @()
    foreach ($variant in @(
        @{ Gold = $true;  Scale = 6; Cutoff = 30 },
        @{ Gold = $true;  Scale = 8; Cutoff = 45 },
        @{ Gold = $true;  Scale = 6; Cutoff = 60 },
        @{ Gold = $true;  Scale = 4; Cutoff = 30 },
        @{ Gold = $true;  Scale = 5; Cutoff = 40 },
        @{ Gold = $true;  Scale = 7; Cutoff = 30 },
        @{ Gold = $false; Scale = 6 },
        @{ Gold = $false; Scale = 4 }
    )) {
        $text = if ($variant.Gold) {
            $prepped = [OwImaging]::ColourIsolate($Bitmap, $Rect, $variant.Scale, 'Gold', $variant.Cutoff)
            try {
                $softwareBitmap = ConvertTo-SoftwareBitmap -Bitmap $prepped
                $result = Wait-WinRtTask -WinRtTask $script:OcrEngine.RecognizeAsync($softwareBitmap) -ResultType ([Windows.Media.Ocr.OcrResult])
            }
            finally { $prepped.Dispose() }
            (($result.Lines | ForEach-Object { $_.Text }) -join ' ').Trim()
        }
        else { Get-TextFromRegion -Bitmap $Bitmap -Rect $Rect -Scale $variant.Scale }

        $seconds = ConvertTo-DurationSeconds $text
        if ($seconds -ge 30 -and $seconds -le 2700) { $votes += $seconds }
    }
    if ($votes.Count -eq 0) { return 0 }
    $best = @($votes | Group-Object | Sort-Object Count -Descending)[0]
    if ($best.Count -lt 2) { return 0 }
    [int]$best.Name
}

function Read-OwnHeroFromPanel {
    <#
      .SYNOPSIS
      Reads the capturing player's own hero from the post-match panel, where
      it is printed as text.

      .DESCRIPTION
      Far more reliable than matching their portrait, because it is a word from
      a 53-name vocabulary rather than a picture. The OCR is mangled in the
      usual ways - EMRE comes back as "fMRf", ILLARI as "IllssRl", CASSIDY as
      "CRSSW" - so it is snapped to the hero list with the same
      confusion-tolerant distance used for player names.

      Also the only trustworthy label available in bulk, which is what made it
      possible to tune the portrait matcher against real data instead of a
      handful of hand-picked rows.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [string[]]$HeroNames
    )

    $rect = New-Rect ([int]($Bitmap.Width * 0.630)) ([int]($Bitmap.Height * 0.325)) `
                     ([int]($Bitmap.Width * 0.140)) ([int]($Bitmap.Height * 0.055))

    $readings = @()
    foreach ($variant in @(@{ S = 3; T = 0 }, @{ S = 4; T = 150 }, @{ S = 4; T = 0 }, @{ S = 6; T = 150 })) {
        $text = Get-TextFromRegion -Bitmap $Bitmap -Rect $rect -Scale $variant.S -Threshold $variant.T
        if (-not $text) { continue }
        foreach ($token in ($text -split '\s+')) {
            $clean = ConvertTo-BattleTag $token
            if ($clean.Length -ge 3) { $readings += $clean }
        }
    }
    if ($readings.Count -eq 0) { return [PSCustomObject]@{ Hero = "Unknown"; Score = 0.0 } }

    $best = $null; $bestScore = 0.0; $runnerUp = 0.0
    foreach ($name in $HeroNames) {
        # Compare against the hero name stripped the same way the reading was.
        $key = ConvertTo-BattleTag $name
        foreach ($reading in $readings) {
            $score = Get-NameSimilarity -A $reading -B $key
            if ($score -gt $bestScore) {
                if ($best -ne $name) { $runnerUp = $bestScore }
                $bestScore = $score; $best = $name
            }
            elseif ($score -gt $runnerUp -and $best -ne $name) { $runnerUp = $score }
        }
    }

    # Short hero names sit close together under this metric, so require a clear
    # winner as well as a decent absolute score.
    if ($bestScore -lt 0.62 -or ($bestScore - $runnerUp) -lt 0.05) {
        return [PSCustomObject]@{ Hero = "Unknown"; Score = [Math]::Round($bestScore, 3) }
    }
    [PSCustomObject]@{ Hero = $best; Score = [Math]::Round($bestScore, 3) }
}

function Read-Outcome {
    <#
      .SYNOPSIS
      Works out whether the match was won or lost from the VICTORY!/DEFEAT!
      banner fading in behind the scoreboard.

      .DESCRIPTION
      The banner is drawn *behind* the table, so all that shows is the slice
      crossing the gap between the two teams, in dark gold or dark red on
      near-black. Two consequences:

      Reading the letters does not work. Their brightness barely differs from
      the background, and even after isolating them by colour the engine spells
      VICTORY as "VILIUffJ" - close enough to see by eye, nowhere near close
      enough to match on.

      Their colour, though, is unmistakable and opposite. On real captures the
      gap measured 7666 red pixels against 24 gold for a defeat, and 1091 gold
      against 414 red for a victory. So classify by colour and only bother
      with OCR if the colours are inconclusive - which also makes the common
      case free.

      Requires a clear majority and a minimum amount of colour, so a capture
      taken after the banner has faded reports Unknown rather than guessing
      off whatever the map background happens to be tinted.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [System.Drawing.Rectangle]$Rect)

    $counts = [OwImaging]::BannerColourCounts($Bitmap, $Rect)
    $gold = $counts[0]; $red = $counts[1]

    if (($gold + $red) -ge 150) {
        if ($gold -gt $red * 1.5) { return "AllyWin" }
        if ($red -gt $gold * 1.5) { return "EnemyWin" }
    }

    # Colours were inconclusive - fall back to trying to read the letters.
    foreach ($mode in @('Gold', 'Red')) {
        foreach ($cutoff in @(12, 20)) {
            $prepped = [OwImaging]::ColourIsolate($Bitmap, $Rect, 3, $mode, $cutoff)
            try {
                $softwareBitmap = ConvertTo-SoftwareBitmap -Bitmap $prepped
                $result = Wait-WinRtTask -WinRtTask $script:OcrEngine.RecognizeAsync($softwareBitmap) -ResultType ([Windows.Media.Ocr.OcrResult])
            }
            finally { $prepped.Dispose() }

            $text = (($result.Lines | ForEach-Object { $_.Text }) -join ' ').Trim()
            $outcome = Get-MatchOutcomeFromText $text
            if ($outcome -ne "Unknown") { return $outcome }
        }
    }
    "Unknown"
}
