# Build-DigitTemplates.ps1
#
# Builds assets\digit-templates.json - one averaged glyph per digit - from the
# screenshots you have already logged.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Build-DigitTemplates.ps1"
#
# You should only need this if Overwatch changes its scoreboard font.
#
# It labels itself, in two rounds. First, every cell whose stored value has
# exactly as many digits as the cell has glyphs lends each glyph that digit as
# a label; the 15% of each digit's glyphs furthest from the average are
# dropped (they are where the old OCR reading was wrong) and the rest
# averaged. Then every glyph is re-read against those templates, and only the
# ones read with a wide margin are averaged into the final templates - so the
# result no longer depends on the old OCR's labels at all.
#
# Options:
#   -Every N -Offset K   use only every Nth logged match, starting at K. Used
#                        to build templates from one half of the log and test
#                        them on the other.
#   -OutPath             write somewhere other than assets\digit-templates.json

param([int]$Every = 1, [int]$Offset = 0, [string]$OutPath)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

if (-not $OutPath) { $OutPath = Join-Path $RootDir 'assets\digit-templates.json' }

$log = @(Import-MatchLog -Path $MatchesJsonPath)
$glyphs = New-Object 'System.Collections.Generic.List[object]'
$used = 0

for ($i = $Offset; $i -lt $log.Count; $i += $Every) {
    $match = $log[$i]
    $path = Join-Path $ScreenshotsDir $match.Screenshot
    if (-not (Test-Path $path)) { continue }
    $bitmap = Get-BitmapFromFile -Path $path
    try {
        $layout = Find-ScoreboardLayout -Bitmap $bitmap
        # A stored row only describes the row the layout now finds if the
        # scoreboard has as many rows as the log has players.
        if (-not $layout -or $layout.Rows.Count -ne @($match.Players).Count) { continue }
        $used++
        foreach ($player in $match.Players) {
            $row = $layout.Rows[$player.Slot - 1]
            foreach ($col in $layout.Columns.Keys) {
                $rect = Get-StatReadRect -Layout $layout -Row $row -Column $col
                $boxes = Get-StatGlyphs -Bitmap $bitmap -Rect $rect -Scale $layout.Scale
                if ($boxes.Count -eq 0) { continue }
                $stored = "$([int]$player.$col)"
                $label = (@($player.UnreadColumns) -notcontains $col) -and $stored.Length -eq $boxes.Count
                for ($k = 0; $k -lt $boxes.Count; $k++) {
                    $glyphs.Add([PSCustomObject]@{
                        Vector = (Get-GlyphVector -Bitmap $bitmap -Box $boxes[$k])
                        Label  = $(if ($label) { [int]"$($stored[$k])" } else { -1 })
                    })
                }
            }
        }
    }
    finally { $bitmap.Dispose() }
    if ($used % 50 -eq 0) { Write-Host "  ...$used captures, $($glyphs.Count) glyphs" -ForegroundColor DarkGray }
}
Write-Host "$used captures, $($glyphs.Count) glyphs." -ForegroundColor Cyan

function Get-TrimmedMean($vectors, [double]$Keep) {
    $mean = [OwDigits]::Mean($vectors)
    $dists = @($vectors | ForEach-Object { [OwDigits]::Distance($_, $mean) } | Sort-Object)
    $cut = $dists[[Math]::Min($dists.Count - 1, [int]($dists.Count * $Keep))]
    $kept = New-Object 'System.Collections.Generic.List[float[]]'
    foreach ($v in $vectors) { if ([OwDigits]::Distance($v, $mean) -le $cut) { $kept.Add($v) } }
    [OwDigits]::Mean($kept)
}

# Round 1: labels from the stored values.
$templates = @{}
foreach ($d in 0..9) {
    $vs = New-Object 'System.Collections.Generic.List[float[]]'
    foreach ($g in $glyphs) { if ($g.Label -eq $d) { $vs.Add($g.Vector) } }
    if ($vs.Count -lt 20) { throw "Only $($vs.Count) labelled glyphs for digit $d - not enough to build a template." }
    $templates[$d] = Get-TrimmedMean $vs 0.85
}

# Round 2: labels from the templates themselves, wide-margin reads only.
$byDigit = @{}; foreach ($d in 0..9) { $byDigit[$d] = New-Object 'System.Collections.Generic.List[float[]]' }
foreach ($g in $glyphs) {
    $m = Get-DigitMatch -Vector $g.Vector -Templates $templates
    if ($m.Distance -le 0.2 -and $m.Margin -ge 0.1) { $byDigit[$m.Digit].Add($g.Vector) }
}
$final = @{}; $counts = [ordered]@{}
foreach ($d in 0..9) {
    $final[$d] = Get-TrimmedMean $byDigit[$d] 0.95
    $counts["$d"] = $byDigit[$d].Count
    Write-Host ("  digit {0}: {1,6} glyphs" -f $d, $byDigit[$d].Count)
}

Export-DigitTemplates -Templates $final -Counts $counts -Path $OutPath
Write-Host "Written to $OutPath" -ForegroundColor Green
