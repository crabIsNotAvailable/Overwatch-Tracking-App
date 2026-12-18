# Ocr-Regions.ps1
#
# Wraps Windows' built-in OCR engine (Windows.Media.Ocr, part of the OS since
# Windows 10) so PowerShell can read text out of specific regions of a
# screenshot. Nothing to install - this is why we're not using Tesseract.
#
# Calling Wait-WinRtTask around every WinRT async call is boilerplate:
# PowerShell has no native await, so we project IAsyncOperation<T> to a .NET
# Task via AsTask and block on it.

. "$PSScriptRoot\Imaging.ps1"

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$script:AsTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Wait-WinRtTask {
    param($WinRtTask, [type]$ResultType)
    $asTask = $script:AsTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}

[Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null

$script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $script:OcrEngine) {
    throw "No OCR language pack installed. In Windows Settings > Time & Language > Language & region, add a language and make sure 'Optical character recognition' is included in its installed features."
}

function ConvertTo-SoftwareBitmap {
    # System.Drawing.Bitmap -> Windows.Graphics.Imaging.SoftwareBitmap, via an
    # in-memory PNG round-trip (there is no direct GDI+ -> WinRT bridge).
    param([System.Drawing.Bitmap]$Bitmap)

    $memoryStream = New-Object System.IO.MemoryStream
    $Bitmap.Save($memoryStream, [System.Drawing.Imaging.ImageFormat]::Png)

    $randomAccessStream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $outputStream = $randomAccessStream.GetOutputStreamAt(0)
    $dataWriter = New-Object Windows.Storage.Streams.DataWriter($outputStream)
    $dataWriter.WriteBytes($memoryStream.ToArray())
    Wait-WinRtTask -WinRtTask $dataWriter.StoreAsync() -ResultType ([uint32]) | Out-Null
    Wait-WinRtTask -WinRtTask $outputStream.FlushAsync() -ResultType ([bool]) | Out-Null
    $randomAccessStream.Seek(0)

    $decoder = Wait-WinRtTask -WinRtTask ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($randomAccessStream)) -ResultType ([Windows.Graphics.Imaging.BitmapDecoder])
    $decoded = Wait-WinRtTask -WinRtTask $decoder.GetSoftwareBitmapAsync() -ResultType ([Windows.Graphics.Imaging.SoftwareBitmap])

    # RecognizeAsync only accepts a few pixel formats; normalise to the one
    # that always works regardless of how the source was encoded.
    [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($decoded, [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)
}

function Get-OcrWords {
    <#
      .SYNOPSIS
      OCRs a region and returns one object per word, with its centre mapped
      back into the original screenshot's coordinate space.

      .DESCRIPTION
      Returning word positions (rather than one joined string) is what lets
      the stat reader tell which column a number belongs to, instead of
      guessing from the order the engine happened to emit them in.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [System.Drawing.Rectangle]$Rect,
        [int]$Scale = 3,
        [single]$Shear = 0,
        [int]$Threshold = 0
    )

    $prepped = [OwImaging]::Prepare($Bitmap, $Rect, $Scale, $Shear, $Threshold)
    try {
        $softwareBitmap = ConvertTo-SoftwareBitmap -Bitmap $prepped
        $result = Wait-WinRtTask -WinRtTask $script:OcrEngine.RecognizeAsync($softwareBitmap) -ResultType ([Windows.Media.Ocr.OcrResult])
    }
    finally { $prepped.Dispose() }

    # Must match the padding Prepare applies, so word positions map back.
    $padX = [int]([Math]::Abs($Shear) * ($Rect.Height * $Scale)) + 16

    $words = @()
    $lineIndex = 0
    foreach ($line in $result.Lines) {
        foreach ($w in $line.Words) {
            $words += [PSCustomObject]@{
                Text    = $w.Text
                Line    = $lineIndex
                CenterX = [int](($w.BoundingRect.X + $w.BoundingRect.Width / 2 - $padX) / $Scale) + $Rect.X
            }
        }
        $lineIndex++
    }
    , $words
}

function Get-TextFromRegion {
    <#
      .SYNOPSIS
      OCRs a region and returns the text as one trimmed string.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [System.Drawing.Rectangle]$Rect,
        [int]$Scale = 3,
        [single]$Shear = 0,
        [int]$Threshold = 0
    )
    $words = Get-OcrWords -Bitmap $Bitmap -Rect $Rect -Scale $Scale -Shear $Shear -Threshold $Threshold
    (($words | ForEach-Object { $_.Text }) -join ' ').Trim()
}

# ---------------------------------------------------------------------------
# Stat columns
# ---------------------------------------------------------------------------

# A cell whose brightest pixels never reach this is showing Overwatch's dimmed
# grey zero rather than a real value. Measured on real captures the split is
# absolute: every true zero scored 0 pixels above this, every real value
# scored at least 36.
$script:StatInkCutoff = 190

# Geometry of the per-column composite, in source pixels at 2560x1440.
$script:NarrowCellWidth = 40    # E / A / D hold one or two digits
$script:WideCellWidth   = 108   # DMG / H / MIT run to "10,145"
$script:CellHeightRatio = 0.40  # fraction of a row's height to take
$script:CompositeScale  = 6
$script:CompositeGap    = 20

function Read-AllStats {
    <#
      .SYNOPSIS
      Reads all six stat columns for all ten players of a scoreboard.

      .DESCRIPTION
      The narrow columns (elims, assists, deaths) are read a *column at a
      time*: one team's five cells from a column are laid out side by side as
      a single line before OCR.

      This is worth the trouble because Windows' OCR engine simply refuses to
      return anything for a digit sitting alone in whitespace - which is most
      of that grid - but reads the same digits reliably when they form a run
      like "6 7 9 8 9". Measured on real captures, reading per row got deaths
      right 45% of the time; reading per column gets 100%.

      Five cells to a line is the sweet spot. All ten at once reads worse, not
      better - the line gets long enough that digits start falling off it. But
      a column where only one or two of a team's five hold a value doesn't give
      the engine enough of a run either, so those borrow the other team's cells
      purely as padding.

      The wide columns (damage, healing, mitigated) go the other way and are
      read one cell at a time. Their values already have enough shape to be
      recognised alone, and lining them up hurt - a mitigation of 1,903 came
      back as 11903 from a composite and 1903 when read on its own.

      Cells are ink-tested first. A cell with no bright pixels is showing a
      dimmed zero, so it is recorded as zero and left out of the composite -
      both because that is a confident answer, and because leaving the faint
      grey glyphs in was breaking the engine's segmentation of the rest.

      .OUTPUTS
      One object per row: the six stats, plus the columns that held a value
      OCR could not read, so the dashboard can flag the row instead of
      quietly showing a wrong zero.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        $Columns,
        [array]$Rows,
        [double]$Scale = 1.0
    )

    $results = @()
    foreach ($row in $Rows) { $results += [ordered]@{ Stats = [ordered]@{}; Unread = @() } }

    $cellH = [int](87.0 * $Scale * $script:CellHeightRatio)

    foreach ($col in $Columns.Keys) {
        $isWide = $col -in @('Damage', 'Healing', 'Mitigated')
        $cellW = [int]($(if ($isWide) { $script:WideCellWidth } else { $script:NarrowCellWidth }) * $Scale)
        $centerX = $Columns[$col]

        # Ink-test every cell, and collect the ones that actually hold a value.
        $inked = @()
        for ($i = 0; $i -lt $Rows.Count; $i++) {
            $rect = New-Rect ([int]($centerX - $cellW / 2)) ([int]($Rows[$i].CenterY - $cellH / 2)) $cellW $cellH
            if ([OwImaging]::CountBright($Bitmap, $rect, $script:StatInkCutoff) -gt 0) {
                $inked += [PSCustomObject]@{ Index = $i; Rect = $rect }
            }
            else { $results[$i].Stats[$col] = 0 }
        }
        if ($inked.Count -eq 0) { continue }

        if ($isWide) {
            # One cell at a time, read twice at different scales. Most cells
            # agree; where they don't, a third reading breaks the tie, because
            # the two ways these go wrong need opposite treatment - one read
            # dropping a leading digit ("1,467" as 467) versus one inventing a
            # different digit (1,559 as 7559) - and there is no telling them
            # apart from a single pair.
            $values = New-Object 'System.Object[]' $inked.Count
            for ($k = 0; $k -lt $inked.Count; $k++) {
                $alone  = (Read-CellLine -Bitmap $Bitmap -Cells @($inked[$k]) -CellWidth $cellW -CellHeight $cellH)[0]
                $second = Read-SingleCell -Bitmap $Bitmap -Rect $inked[$k].Rect -Scale 4
                if ($alone -eq $second) { $values[$k] = $alone; continue }

                # A leading "1," is thin and often missed altogether, so when
                # one reading is the tail of the other the longer one is right
                # (1,467 read as 467). That is different from two readings of
                # the same length disagreeing on a digit, which needs a third
                # opinion to settle.
                $extended = Select-ExtendedReading -A $alone -B $second
                if ($null -ne $extended) { $values[$k] = $extended; continue }

                $third = Read-SingleCell -Bitmap $Bitmap -Rect $inked[$k].Rect -Scale 7
                $values[$k] = Select-AgreedReading -Readings @($alone, $second, $third)
            }
        }
        else {
            # One line per team. Ten cells in a single line reads *worse* than
            # five - the line gets long enough that the engine starts losing
            # digits off it - so the two blocks are read separately.
            $values = New-Object 'System.Object[]' $inked.Count
            # Team blocks from the rows themselves, so a 6v6 board splits 0-5 / 6-11.
            $allyCount = @($Rows | Where-Object { $_.Team -eq 'Ally' }).Count
            foreach ($band in @(@(0, ($allyCount - 1)), @($allyCount, ($Rows.Count - 1)))) {
                $mine = @($inked | Where-Object { $_.Index -ge $band[0] -and $_.Index -le $band[1] })
                if ($mine.Count -eq 0) { continue }

                # With only one or two values in a team's column there isn't
                # enough of a run for the engine to latch onto, and it returns
                # nothing at all. Borrowing the other team's cells for the same
                # column pads the line out; their readings are discarded.
                $cells = $mine
                if ($mine.Count -lt 3) {
                    $cells = @($mine) + @($inked | Where-Object { $_.Index -lt $band[0] -or $_.Index -gt $band[1] })
                }

                $read = Read-CellLine -Bitmap $Bitmap -Cells $cells -CellWidth $cellW -CellHeight $cellH
                for ($k = 0; $k -lt $mine.Count; $k++) {
                    $slot = [array]::IndexOf($inked, $mine[$k])
                    $values[$slot] = $read[$k]
                }
            }
        }

        for ($k = 0; $k -lt $inked.Count; $k++) {
            $i = $inked[$k].Index
            if ($null -ne $values[$k]) { $results[$i].Stats[$col] = $values[$k] }
            else {
                # There was ink here but nothing legible came back.
                $results[$i].Stats[$col] = 0
                $results[$i].Unread += $col
            }
        }
    }

    # Put the columns back in their canonical order for output.
    $out = @()
    foreach ($r in $results) {
        $ordered = [ordered]@{}
        foreach ($col in $Columns.Keys) { $ordered[$col] = $r.Stats[$col] }
        $out += [PSCustomObject]@{ Stats = $ordered; Unread = @($r.Unread) }
    }
    , $out
}

function Select-ExtendedReading {
    <#
      .SYNOPSIS
      If one reading is exactly the other with extra digits on the front,
      returns the longer one. Otherwise returns $null, meaning these two
      disagree in a way this rule can't settle.
    #>
    param($A, $B)
    if ($null -eq $A -or $null -eq $B) { return $null }

    $a = "$A"; $b = "$B"
    if ($a.Length -eq $b.Length) { return $null }
    $long = if ($a.Length -gt $b.Length) { $a } else { $b }
    $short = if ($a.Length -gt $b.Length) { $b } else { $a }
    if ($long.EndsWith($short)) { return [int]$long }
    $null
}

function Select-AgreedReading {
    <#
      .SYNOPSIS
      Picks the value most of several readings of the same cell agree on.

      .DESCRIPTION
      Falls back to the longest when they all differ, since a read that has
      gone wrong by dropping the leading digit is more common than one that
      has gone wrong by adding a digit.
    #>
    param([array]$Readings)

    $values = @($Readings | Where-Object { $null -ne $_ })
    if ($values.Count -eq 0) { return $null }

    $best = $values | Group-Object | Sort-Object `
        @{ E = { $_.Count }; Descending = $true }, `
        @{ E = { "$($_.Name)".Length }; Descending = $true } | Select-Object -First 1
    [int]$best.Name
}

function Read-SingleCell {
    <#
      .SYNOPSIS
      Reads one stat cell on its own, generously padded.

      .DESCRIPTION
      Only used for the wide columns. A lone one or two digit number is not
      readable this way (which is the whole reason Read-TeamStats composites
      the narrow columns), but a four or five digit number with a comma in it
      has enough shape to be recognised by itself.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [System.Drawing.Rectangle]$Rect, [int]$Scale = 4)

    # Padded so the glyphs aren't flush against the crop edge, which the OCR
    # engine dislikes - but only words whose centre lands inside the *original*
    # cell are kept. Without that filter the padding reaches into the next
    # column and its digits get concatenated on: a real capture turned a
    # mitigation of 1,903 into 11903 that way.
    $padded = New-Rect ($Rect.X - 10) ($Rect.Y - 8) ($Rect.Width + 20) ($Rect.Height + 16)
    $words = Get-OcrWords -Bitmap $Bitmap -Rect $padded -Scale $Scale
    $inside = @($words | Where-Object { $_.CenterX -ge $Rect.X -and $_.CenterX -le ($Rect.X + $Rect.Width) })
    $digits = -join (@($inside | Sort-Object CenterX | ForEach-Object { $_.Text -replace '[^\d]', '' }))
    if (-not $digits) { return $null }
    [int]$digits
}

function Read-CellLine {
    <#
      .SYNOPSIS
      Draws the given cells side by side into one image, OCRs it, and returns
      one value per cell (or $null where nothing was read).
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [array]$Cells,
        [int]$CellWidth,
        [int]$CellHeight
    )

    $scale = $script:CompositeScale
    $gap = $script:CompositeGap
    $slotW = $CellWidth * $scale + $gap
    $margin = 16

    $composite = New-Object System.Drawing.Bitmap(($slotW * $Cells.Count + $margin * 2), ($CellHeight * $scale + 24))
    try {
        $g = [System.Drawing.Graphics]::FromImage($composite)
        $g.Clear([System.Drawing.Color]::Black)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        for ($i = 0; $i -lt $Cells.Count; $i++) {
            $dst = New-Object System.Drawing.Rectangle(($margin + $i * $slotW), 12, ($CellWidth * $scale), ($CellHeight * $scale))
            $g.DrawImage($Bitmap, $dst, $Cells[$i].Rect, [System.Drawing.GraphicsUnit]::Pixel)
        }
        $g.Dispose()

        $softwareBitmap = ConvertTo-SoftwareBitmap -Bitmap $composite
        $result = Wait-WinRtTask -WinRtTask $script:OcrEngine.RecognizeAsync($softwareBitmap) -ResultType ([Windows.Media.Ocr.OcrResult])
    }
    finally { $composite.Dispose() }

    # Collect every digit-bearing word per slot, then join them left to right.
    # A thousands separator makes the engine emit "11" and "972" as separate
    # words for one cell, so taking only the first would report 11.
    $bySlot = @{}
    foreach ($line in $result.Lines) {
        foreach ($word in $line.Words) {
            $digits = $word.Text -replace '[^\d]', ''
            if (-not $digits) { continue }
            $centre = $word.BoundingRect.X + $word.BoundingRect.Width / 2 - $margin
            $slot = [int][Math]::Floor($centre / $slotW)
            if ($slot -lt 0 -or $slot -ge $Cells.Count) { continue }
            if (-not $bySlot.ContainsKey($slot)) { $bySlot[$slot] = @() }
            $bySlot[$slot] += [PSCustomObject]@{ X = $word.BoundingRect.X; Digits = $digits }
        }
    }

    $values = New-Object 'System.Object[]' $Cells.Count
    foreach ($slot in $bySlot.Keys) {
        $joined = -join (@($bySlot[$slot] | Sort-Object X | ForEach-Object { $_.Digits }))
        if ($joined) { $values[$slot] = [int]$joined }
    }
    , $values
}

function ConvertTo-CleanNumber {
    # Strips everything but digits (thousands commas, stray OCR noise).
    param([string]$Text)
    $digits = ($Text -replace '[^\d]', '')
    if ([string]::IsNullOrEmpty($digits)) { 0 } else { [int]$digits }
}

# ---------------------------------------------------------------------------
# Player names
# ---------------------------------------------------------------------------

# Preprocessing variants tried for every name; the roster matcher then picks
# whichever reading it can make the most sense of.
#
# Shearing by +0.15 undoes the scoreboard font's italic slant and is by far
# the biggest single win - it turns "S/BfRHuMflfS" into exactly
# "SIBERHOMELES". But no one setting wins everywhere: on real captures the
# threshold that read CRABISBAD cleanly returned nothing for MIGHTYMEKA, and
# vice versa. Since each pass is only a few tens of milliseconds, running
# several and keeping the best is worth it.
$script:NameVariants = @(
    @{ Scale = 6; Shear = 0.15; Threshold = 150 },
    @{ Scale = 6; Shear = 0.15; Threshold = 110 },
    @{ Scale = 6; Shear = 0.15; Threshold = 190 },
    @{ Scale = 5; Shear = 0.15; Threshold = 150 },
    @{ Scale = 6; Shear = 0.0;  Threshold = 0   },
    @{ Scale = 4; Shear = 0.0;  Threshold = 0   }
)

function Get-NameCandidates {
    <#
      .SYNOPSIS
      Returns the distinct raw strings OCR produced for one name region,
      across all preprocessing variants.

      .DESCRIPTION
      Only the topmost OCR line is considered - the line below the name is the
      player's equipped title ("Cardboard Support"), which used to be
      concatenated straight into the name.

      Tokens shorter than three characters are discarded: BattleTags are at
      least three characters, and the short fragments here are always the
      endorsement-level badge or the icon inside a highlighted player's
      nameplate bleeding into the crop.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [System.Drawing.Rectangle]$Rect
    )

    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($v in $script:NameVariants) {
        $words = Get-OcrWords -Bitmap $Bitmap -Rect $Rect -Scale $v.Scale -Shear $v.Shear -Threshold $v.Threshold
        $usable = @($words | Where-Object { $_.Text.Length -ge 3 })
        if ($usable.Count -eq 0) { continue }

        # Prefer the topmost line: that is the name, and anything below it is
        # the player's equipped title. Only fall through to lower lines when
        # the top one gave nothing, which happens on short names the engine
        # decides to group with the title instead.
        foreach ($line in @(($usable | Select-Object -ExpandProperty Line -Unique | Sort-Object))) {
            $onLine = @($usable | Where-Object { $_.Line -eq $line })
            # Names are rendered in capitals and the title beneath them is not,
            # so a token that is mostly lowercase is the title bleeding into the
            # crop. Prefer capitalised tokens, but fall back to the longest so a
            # name the engine happened to read in lowercase is still picked up.
            $best = ($onLine | Sort-Object `
                @{ E = { (Get-UppercaseRatio $_.Text) -ge 0.4 }; Descending = $true }, `
                @{ E = { $_.Text.Length }; Descending = $true } | Select-Object -First 1).Text
            if ($best -and -not $candidates.Contains($best)) { $candidates.Add($best) }
            break
        }
    }
    # Returned as a typed array so callers can nest these per row without
    # PowerShell flattening them together.
    [string[]]$candidates.ToArray()
}

function Get-UppercaseRatio {
    # Share of a token's letters that are capitals. Scoreboard names are all
    # capitals; the title line underneath is Title Case.
    param([string]$Text)
    $letters = [regex]::Matches($Text, '\p{L}').Count
    if ($letters -eq 0) { return 0.0 }
    [regex]::Matches($Text, '\p{Lu}').Count / [double]$letters
}

function ConvertTo-BattleTag {
    <#
      .SYNOPSIS
      Coerces an OCR'd string into something that could actually be a
      BattleTag, used as the display name when nothing in the roster matches.

      .DESCRIPTION
      Overwatch names are letters and digits only - no punctuation, no spaces -
      so any "/", "(" or "$" in a read is guaranteed to be an OCR error.
      Rather than delete those characters and lose a letter position, map the
      ones with an unambiguous visual twin ("/" is nearly always an I in this
      font) and drop the rest. Names are also capped at 12 characters.

      The scoreboard renders every name in capitals, so a lowercase letter in a
      read is always a misread too, and folding it to uppercase loses nothing.
      It also makes preprocessing variants that disagreed only on case agree,
      which is what the confidence vote counts.
    #>
    param([string]$Text)
    if (-not $Text) { return "" }

    $mapped = $Text `
        -replace '[/\\|!\[\]]', 'I' `
        -replace '\$', 'S' `
        -replace '\(', 'C' `
        -replace '\)', 'J' `
        -replace 'ß', 'A'   # no capital form exists, so it can't be on an
                            # all-caps scoreboard; it is the italic A misread

    # Keep Unicode letters and digits so Cyrillic and other non-Latin names
    # survive; strip everything else.
    $clean = ($mapped -replace '[^\p{L}\p{N}]', '').ToUpperInvariant()
    if ($clean.Length -gt 12) { $clean = $clean.Substring(0, 12) }
    $clean
}

# ---------------------------------------------------------------------------
# Map, clock and outcome
# ---------------------------------------------------------------------------

function ConvertTo-MapKey {
    param([string]$Text)
    if (-not $Text) { return "" }
    $decomposed = $Text.Normalize([Text.NormalizationForm]::FormD)
    (($decomposed -replace '[^\p{L}\p{N}]', '') -replace '[^A-Za-z0-9]', '').ToUpperInvariant()
}

function Get-EditSimilarity {
    param([string]$A, [string]$B)
    if (-not $A -or -not $B) { return 0.0 }
    if ($A -eq $B) { return 1.0 }
    $previous = 0..$B.Length
    for ($i = 1; $i -le $A.Length; $i++) {
        $current = New-Object 'int[]' ($B.Length + 1)
        $current[0] = $i
        for ($j = 1; $j -le $B.Length; $j++) {
            $cost = if ($A[$i - 1] -eq $B[$j - 1]) { 0 } else { 1 }
            $current[$j] = [Math]::Min([Math]::Min($current[$j - 1] + 1, $previous[$j] + 1), $previous[$j - 1] + $cost)
        }
        $previous = $current
    }
    1.0 - ($previous[$B.Length] / [double][Math]::Max($A.Length, $B.Length))
}

function Resolve-CanonicalMapName {
    <# Maps OCR text such as NEW QUEN STRET to the saved map list. #>
    param([string]$Text, [string[]]$Maps = $CanonicalMaps)
    if (-not $Text) { return "Unknown" }
    $parts = [regex]::Split($Text.Trim(), '\s+[|Il1J]\s+')
    $candidate = $parts[$parts.Count - 1].Trim()
    $candidateKey = ConvertTo-MapKey $candidate
    if (-not $candidateKey) { return "Unknown" }
    $best = $null; $bestScore = 0.0
    foreach ($map in $Maps) {
        $mapKey = ConvertTo-MapKey $map
        $score = if ($candidateKey.Contains($mapKey) -or $mapKey.Contains($candidateKey)) { 1.0 }
                 else { Get-EditSimilarity -A $candidateKey -B $mapKey }
        if ($score -gt $bestScore) { $bestScore = $score; $best = $map }
    }
    if ($bestScore -ge 0.70) { return $best }
    $candidate
}

function Get-MatchOutcomeFromText {
    <#
      .SYNOPSIS
      Looks for a "VICTORY!"/"DEFEAT!" fragment in text read from the region
      where the banner fades in behind the scoreboard.

      "Ally" means the capturing player's own team - Overwatch always lists
      your team first - so VICTORY means Ally won.
    #>
    param([string]$Text)
    if (-not $Text) { return "Unknown" }
    # The banner is large, faint and partly hidden behind the table, so match
    # on fragments rather than the whole word.
    if ($Text -match '(?i)(VICT|ICTO|CTOR|TORY)') { return "AllyWin" }
    if ($Text -match '(?i)(DEFE|EFEA|FEAT)')      { return "EnemyWin" }
    "Unknown"
}

function ConvertTo-DurationSeconds {
    <#
      .SYNOPSIS
      Parses the HUD match clock ("TIME:10:48") into seconds.

      .DESCRIPTION
      The clock is stylised enough that OCR routinely returns letters where
      digits should be - real reads from captures include "TIMf:lC48" for
      10:48 and "TIMf:4 09" for 4:09. Since every character after the label is
      known to be a digit or a separator, letters can safely be mapped back to
      the digit they resemble. Returns 0 when nothing plausible is found.
    #>
    param([string]$Text)
    if (-not $Text) { return 0 }

    # Strip the "TIME" label first (itself often misread), so its letters
    # can't be mapped into digits below.
    $body = $Text -replace '(?i)[T7]\s*[I1l/|]\s*M\s*[EF]', ''

    # Everything left should be digits; map the usual look-alikes back.
    $body = $body `
        -replace '[lIi|/\\]', '1' `
        -replace '[OoCcQD]', '0' `
        -replace '[Ss]', '5' `
        -replace '[Bb]', '8' `
        -replace '[Zz]', '2' `
        -replace '[gq]', '9' `
        -replace '[Aa]', '4'

    if ($body -match '(\d{1,2})\s*[:.;,''`]\s*(\d{2})') {
        $seconds = [int]$Matches[2]
        if ($seconds -lt 60) { return ([int]$Matches[1] * 60) + $seconds }
    }
    # Separator lost entirely: "1048" -> 10:48, "409" -> 4:09.
    $digits = ($body -replace '[^\d]', '')
    if ($digits.Length -ge 3 -and $digits.Length -le 4) {
        $seconds = [int]$digits.Substring($digits.Length - 2)
        $minutes = [int]$digits.Substring(0, $digits.Length - 2)
        if ($seconds -lt 60) { return $minutes * 60 + $seconds }
    }
    0
}
