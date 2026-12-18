# Layout.ps1
#
# Works out where the scoreboard actually is in a given screenshot, instead of
# trusting hardcoded pixel coordinates.
#
# Why this exists: the post-match scoreboard is a horizontally centred table
# whose width depends on how many perk icons the rows happen to show, so the
# stat columns move between matches. Two real captures taken minutes apart had
# their DMG column at x=1226 and x=1186 respectively - which is exactly why
# the previous fixed-coordinate config read stats out of the wrong columns
# roughly half the time.
#
# What *is* stable, measured across those captures, is where things sit
# relative to the table's own edges:
#   - every stat column is a fixed distance from the table's RIGHT edge
#     (within 2px on both captures)
#   - the role icon, hero portrait and name sit a fixed distance from the LEFT
#     edge
# So we find the table's white header bar (which spans its full width), take
# its left/right edges as anchors, and derive everything from those.

. "$PSScriptRoot\Imaging.ps1"
. "$PSScriptRoot\Digits.ps1"

# Offsets below are in pixels at 2560x1440 and get scaled for other
# resolutions. Distances measured leftward from the table's right edge:
$StatColumnOffsetsFromRight = [ordered]@{
    Elims = 599; Assists = 533; Deaths = 465; Damage = 357; Healing = 235; Mitigated = 112
}
# ...and rightward from the table's left edge:
$RoleIconOffset    = 2    # role glyph (shield / bars / cross)
$RoleIconWidth     = 28
$PortraitOffset    = 30   # hero portrait tile
$PortraitWidth     = 84
$NameOffset        = 120  # player name text (enemy rows have no endorsement
                          # badge, so their names start further left)
$NameWidth         = 316  # stops short of the perk icons: a bright circle
                          # inside the crop derails the OCR engine

$StatStripPadding  = 46   # slack either side of the E..MIT span
$ReferenceWidth    = 2560.0

function Find-ScoreboardLayout {
    <#
      .SYNOPSIS
      Locates the scoreboard in $Bitmap and returns every crop rectangle the
      reader needs, or $null if no scoreboard could be found.
    #>
    param([System.Drawing.Bitmap]$Bitmap)

    $imgW = $Bitmap.Width
    $imgH = $Bitmap.Height
    $s = $imgW / $ReferenceWidth

    # --- 1. The white header bar (the strip carrying "E A D DMG H MIT") -----
    # It is the widest run of near-white pixels in the upper third of the
    # screen; nothing else up there is both that bright and that wide.
    $searchTop    = [int]($imgH * 0.09)
    $searchBottom = [int]($imgH * 0.26)
    $searchLeft   = [int]($imgW * 0.06)
    $searchRight  = [int]($imgW * 0.90)
    $minRun       = [int]($imgW * 0.22)

    $hits = @()
    for ($y = $searchTop; $y -lt $searchBottom; $y++) {
        $run = [OwImaging]::LongestBrightRun($Bitmap, $y, $searchLeft, $searchRight, 185)
        if ($run[1] -ge $minRun) {
            $hits += [PSCustomObject]@{ Y = $y; Start = $run[0]; Length = $run[1] }
        }
    }
    if ($hits.Count -lt 5) { return $null }

    # Take the widest scanline as the authoritative edges - a couple of rows
    # at the very top/bottom of the bar get antialiased and read narrower.
    $widest = $hits | Sort-Object Length -Descending | Select-Object -First 1
    $barTop    = ($hits | Measure-Object Y -Minimum).Minimum
    $barBottom = ($hits | Measure-Object Y -Maximum).Maximum
    $tableLeft  = $widest.Start
    $tableRight = $widest.Start + $widest.Length

    # --- 2. The two team blocks --------------------------------------------
    # The ally block reads blue and the enemy block red, with the "VS" divider
    # neutral between them. Classify each scanline by the majority colour
    # across the table's width.
    $bandTop = $barBottom + 2
    $bandBottom = [int]($imgH * 0.93)
    $profile = [OwImaging]::TeamRowProfile($Bitmap, $tableLeft, $tableRight, $bandTop, $bandBottom)

    $ally  = Get-LongestRun -Profile $profile -Value 1  -Offset $bandTop
    $enemy = Get-LongestRun -Profile $profile -Value -1 -Offset $bandTop
    if (-not $ally -or -not $enemy) { return $null }
    # Each block holds exactly five players; a block much shorter than the
    # other means we clipped something and the read would be garbage.
    if ($ally.Length -lt $imgH * 0.15 -or $enemy.Length -lt $imgH * 0.15) { return $null }

    # --- 3. Stat columns ----------------------------------------------------
    # The header prints E A D DMG H MIT directly above the columns, so where
    # those labels are found they are used as-is. The fixed offsets were
    # measured on 5v5 tables, and a 6v6 table packs the columns differently -
    # E/A/D sit ~57px apart instead of 66, and E lands ~88px from where the
    # offsets put it - so every stat in a 6v6 match was read from the wrong
    # place. The offsets remain as the fallback.
    $offsetCols = [ordered]@{}
    foreach ($k in $StatColumnOffsetsFromRight.Keys) {
        $offsetCols[$k] = $tableRight - $StatColumnOffsetsFromRight[$k] * $s
    }
    $cols = Find-HeaderColumns -Bitmap $Bitmap -TableLeft $tableLeft -TableRight $tableRight `
        -BarTop $barTop -BarBottom $barBottom -Scale $s -Expected $offsetCols
    $columnSource = 'Header'
    if (-not $cols) { $cols = $offsetCols; $columnSource = 'Offsets' }

    # --- 4. Rows -----------------------------------------------------------
    # Every row carries a white role icon in the coloured strip down the left
    # edge, centred on the row. Counting them handles 6v6 (six per team), and
    # because the strip sits far left of anything a tooltip can cover, a perk
    # tooltip left open over the table no longer shifts the rows - it did, by
    # up to 37px, because it broke the team colour bands the rows were
    # divided from. The bands remain the fallback.
    $rows = @()
    $teams = Find-RoleIconRows -Bitmap $Bitmap -TableLeft $tableLeft -Top ($barBottom + 4) `
        -Bottom ([int]($imgH * 0.95)) -Scale $s
    $rowSource = 'Icons'
    if (-not $teams) {
        $rowSource = 'Bands'
        $teams = @()
        foreach ($band in @($ally, $enemy)) {
            $h = $band.Length / 5.0
            $teams += , @(0..4 | ForEach-Object { [PSCustomObject]@{ CenterY = $band.Start + $h * ($_ + 0.5); RowHeight = $h } })
        }
    }
    foreach ($t in 0..1) {
        foreach ($r in $teams[$t]) {
            $rows += New-RowLayout -CenterY $r.CenterY -RowHeight $r.RowHeight `
                -Team $(if ($t -eq 0) { 'Ally' } else { 'Enemy' }) -TableLeft $tableLeft -Columns $cols -Scale $s
        }
    }

    # Read widths follow the real column spacing, so a 6v6 table's tighter
    # E/A/D columns don't reach into each other.
    $narrowRead = [Math]::Min(60 * $s, 0.9 * ($cols.Assists - $cols.Elims))
    $wideRead = [Math]::Min(116 * $s, 0.95 * ($cols.Healing - $cols.Damage))

    # The strip the VICTORY/DEFEAT lettering crosses: the exact gap between
    # the last ally row and the first enemy row, from just right of the "VS"
    # label to the table's edge, which is where the lettering sits. The old
    # OutcomeRect came from the team colour bands and clipped a few pixel rows
    # of the red enemy team, which read as a DEFEAT banner.
    $lastAlly = @($rows | Where-Object { $_.Team -eq 'Ally' })[-1]
    $firstEnemy = @($rows | Where-Object { $_.Team -eq 'Enemy' })[0]
    $gapTop = [int]($lastAlly.CenterY + $lastAlly.RowHeight / 2) + 4
    $gapBottom = [int]($firstEnemy.CenterY - $firstEnemy.RowHeight / 2) - 4
    $bannerLeft = [int](($tableLeft + $tableRight) / 2 + 60 * $s)
    $bannerRect = New-Rect $bannerLeft $gapTop ([int]$tableRight - $bannerLeft) ([Math]::Max(1, $gapBottom - $gapTop))

    [PSCustomObject]@{
        TeamSize    = @($teams[0]).Count
        ColumnSource= $columnSource
        RowSource   = $rowSource
        NarrowReadWidth = $narrowRead
        WideReadWidth   = $wideRead
        TableLeft   = $tableLeft
        TableRight  = $tableRight
        TableWidth  = $tableRight - $tableLeft
        HeaderTop   = $barTop
        HeaderBottom= $barBottom
        Scale       = $s
        Columns     = $cols
        Rows        = $rows
        # Map name and match clock live in the top-right HUD, independent of
        # the table, so these stay proportional to the screen. The clock box
        # runs to the screen edge because "TIME:10:48" is noticeably wider
        # than "TIME:4:09" and a snug box clipped the longer one.
        MapRect     = (New-CenteredRect ($imgW * 0.8066) ($imgH * 0.0417) ($imgW * 0.246) ($imgH * 0.035))
        ClockRect   = (New-Rect ([int]($imgW * 0.925)) ([int]($imgH * 0.0167)) ([int]($imgW * 0.072)) ([int]($imgH * 0.0444)))
        BannerRect  = $bannerRect
        # The victory/defeat banner is drawn behind the table, so the only
        # part of it on show is the slice crossing the gap between the two
        # team blocks. Including any of the table itself just hands the OCR
        # engine a screenful of names and numbers to prefer instead.
        OutcomeRect = (New-Rect $tableLeft ($ally.Start + $ally.Length) `
                                ($tableRight - $tableLeft) ($enemy.Start - ($ally.Start + $ally.Length)))
    }
}

function New-RowLayout {
    param(
        [double]$CenterY, [double]$RowHeight, [string]$Team,
        [int]$TableLeft, $Columns, [double]$Scale
    )

    # The name sits on the upper line of the row; below it Overwatch prints the
    # player's equipped title ("Cardboard Support"), which used to get OCR'd
    # into the name and mangle it. Crop to the name line only.
    $nameTop    = $CenterY - $RowHeight * 0.32
    $nameHeight = $RowHeight * 0.48

    $statLeft  = $Columns.Elims - $StatStripPadding * $Scale
    $statRight = $Columns.Mitigated + $StatStripPadding * $Scale

    [PSCustomObject]@{
        Team    = $Team
        CenterY = [int]$CenterY
        RowHeight = $RowHeight
        Role    = (New-Rect ($TableLeft + [int]($RoleIconOffset * $Scale)) ([int]($CenterY - $RowHeight * 0.28)) `
                            ([int]($RoleIconWidth * $Scale)) ([int]($RowHeight * 0.56)))
        Portrait= (New-Rect ($TableLeft + [int]($PortraitOffset * $Scale)) ([int]($CenterY - $RowHeight * 0.5)) `
                            ([int]($PortraitWidth * $Scale)) ([int]$RowHeight))
        Name    = (New-Rect ($TableLeft + [int]($NameOffset * $Scale)) ([int]$nameTop) `
                            ([int]($NameWidth * $Scale)) ([int]$nameHeight))
        # One wide strip covering all six stat columns. Reading them together
        # is markedly more accurate than cropping each cell: Windows' OCR
        # engine refuses to return anything for a lone digit on its own, but
        # reads the same digit fine as part of a row of numbers.
        StatStrip = (New-Rect ([int]$statLeft) ([int]($CenterY - $RowHeight * 0.30)) `
                              ([int]($statRight - $statLeft)) ([int]($RowHeight * 0.60)))
    }
}

function Get-LongestRun {
    # Longest contiguous stretch of $Value in $Profile, returned in source
    # coordinates. Tolerates short gaps so a row separator line or a player
    # highlight doesn't split a team block in two.
    param([int[]]$Profile, [int]$Value, [int]$Offset, [int]$GapTolerance = 12)

    $best = $null; $start = -1; $gap = 0
    for ($i = 0; $i -lt $Profile.Length; $i++) {
        if ($Profile[$i] -eq $Value) {
            if ($start -lt 0) { $start = $i }
            $gap = 0
        }
        elseif ($start -ge 0) {
            $gap++
            if ($gap -gt $GapTolerance) {
                $len = $i - $gap - $start
                if ($null -eq $best -or $len -gt $best.Length) {
                    $best = [PSCustomObject]@{ Start = $start + $Offset; Length = $len }
                }
                $start = -1; $gap = 0
            }
        }
    }
    if ($start -ge 0) {
        $len = $Profile.Length - $gap - $start
        if ($null -eq $best -or $len -gt $best.Length) {
            $best = [PSCustomObject]@{ Start = $start + $Offset; Length = $len }
        }
    }
    $best
}

function Find-HeaderColumns {
    <#
      .SYNOPSIS
      Locates the six stat column labels (E A D DMG H MIT) in the header bar
      and returns their centres, or $null if exactly six were not found where
      they could plausibly be.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap, [int]$TableLeft, [int]$TableRight,
        [int]$BarTop, [int]$BarBottom, [double]$Scale, $Expected
    )

    # The labels are dark grey on the white bar and occupy its right half;
    # inset from the bar's top and bottom, where antialiasing reads as dark.
    $x0 = [int]($TableLeft + ($TableRight - $TableLeft) * 0.45)
    $height = $BarBottom - $BarTop - 3
    if ($height -lt 4) { return $null }
    $counts = [OwDigits]::DarkColumnCounts($Bitmap, (New-Rect $x0 ($BarTop + 2) ($TableRight - $x0) $height), 140)

    # Letters within a label ("D M G") are a few pixels apart; separate labels
    # are 40+ apart.
    $gapTolerance = [int](12 * $Scale)
    $groups = @(); $start = -1; $last = -1
    for ($x = 0; $x -le $counts.Length; $x++) {
        $on = $x -lt $counts.Length -and $counts[$x] -gt 0
        if ($on) {
            if ($start -lt 0) { $start = $x }
            $last = $x
        }
        elseif ($start -ge 0 -and ($x - $last) -gt $gapTolerance -or ($x -eq $counts.Length -and $start -ge 0)) {
            if (($last - $start + 1) -ge 3) { $groups += ($x0 + ($start + $last) / 2.0) }
            $start = -1
        }
    }
    if ($groups.Count -ne 6) { return $null }

    $cols = [ordered]@{}
    $i = 0
    foreach ($k in $Expected.Keys) {
        # A label far from where the offsets expect it means something else in
        # the bar was taken for a label.
        if ([Math]::Abs($groups[$i] - $Expected[$k]) -gt 140 * $Scale) { return $null }
        $cols[$k] = $groups[$i]
        $i++
    }
    $cols
}

function Find-RoleIconRows {
    <#
      .SYNOPSIS
      Finds the role icon down the left edge of every row and returns two
      arrays (ally, enemy) of { CenterY, RowHeight }, or $null if the icons
      don't form two equal, evenly spaced teams of five or six.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [int]$TableLeft, [int]$Top, [int]$Bottom, [double]$Scale)

    $rect = New-Rect ($TableLeft + [int](4 * $Scale)) $Top ([int](24 * $Scale)) ($Bottom - $Top)
    $counts = [OwDigits]::WhiteRowCounts($Bitmap, $rect, 200)

    # Runs of scanlines holding white pixels, bridging the 1-3px breaks inside
    # an icon (the gaps between the support cross's arms, the tank shield's
    # inner edge).
    $blobs = @(); $start = -1; $last = -1
    for ($y = 0; $y -le $counts.Length; $y++) {
        $on = $y -lt $counts.Length -and $counts[$y] -ge 2
        if ($on) { if ($start -lt 0) { $start = $y }; $last = $y }
        elseif ($start -ge 0 -and (($y - $last) -gt 3 -or $y -eq $counts.Length)) {
            $h = $last - $start + 1
            if ($h -ge 10 * $Scale -and $h -le 40 * $Scale) { $blobs += ($Top + ($start + $last) / 2.0) }
            $start = -1
        }
    }
    if ($blobs.Count -lt 10) { return $null }

    # Split into blocks wherever the gap is much wider than a row: the "VS"
    # divider between the teams, and anything bright below the table.
    $spacings = @(); for ($i = 1; $i -lt $blobs.Count; $i++) { $spacings += $blobs[$i] - $blobs[$i - 1] }
    $rowPitch = (@($spacings | Sort-Object))[[int]($spacings.Count / 2)]
    $blocks = @(); $current = @($blobs[0])
    for ($i = 1; $i -lt $blobs.Count; $i++) {
        if ($blobs[$i] - $blobs[$i - 1] -gt 1.5 * $rowPitch) { $blocks += , $current; $current = @() }
        $current += $blobs[$i]
    }
    $blocks += , $current
    if ($blocks.Count -lt 2) { return $null }

    # Your team is always listed first, directly under the header.
    $teams = @($blocks[0], $blocks[1])
    # Anything bright just under the table lands within a row-pitch of the
    # last enemy icon and joins their block (seen on 28 captures). Your own
    # block is never affected, so it decides how many rows a team has.
    if ($teams[1].Count -gt $teams[0].Count) { $teams[1] = @($teams[1][0..($teams[0].Count - 1)]) }
    if ($teams[0].Count -ne $teams[1].Count -or $teams[0].Count -notin @(5, 6)) { return $null }

    $out = @()
    foreach ($team in $teams) {
        $gaps = @(); for ($i = 1; $i -lt $team.Count; $i++) { $gaps += $team[$i] - $team[$i - 1] }
        $pitch = (@($gaps | Sort-Object))[[int]($gaps.Count / 2)]
        # Loose on purpose: a zoomed scoreboard cut off by the bottom of the
        # screen squeezes its last gap from 96px to 80px, and its icons are
        # still exactly on the rows. Equal team sizes are the real guard.
        foreach ($g in $gaps) { if ($g -lt 0.75 * $pitch -or $g -gt 1.25 * $pitch) { return $null } }
        $out += , @($team | ForEach-Object { [PSCustomObject]@{ CenterY = $_; RowHeight = $pitch } })
    }
    , $out
}
