# Digits.ps1
#
# Reads scoreboard stat cells by recognising the digits directly, instead of
# asking Windows' general-purpose OCR engine.
#
# The scoreboard prints every stat in one fixed font, white on a saturated red
# or blue row. That is close to the easiest possible case for template
# matching and close to the hardest for a document OCR engine, which by its
# own behaviour declines to read a digit sitting alone in whitespace. Across
# 586 logged matches the engine left 576 death cells unread (stored as 0) and
# produced values such as 79,488 deaths for a cell that plainly read "4".

. "$PSScriptRoot\Imaging.ps1"

if (-not ("OwDigits" -as [type])) {
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class OwDigits
{
    // The darkest of the three channels. White text keeps all three high, while
    // the red and blue row backgrounds - and the brighter blue of your own row -
    // each have at least one channel near zero. So this one number separates
    // ink from background regardless of which team's colour is behind it.
    public static byte[] InkMap(Bitmap src, Rectangle r)
    {
        r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        byte[] ink = new byte[r.Width * r.Height];
        BitmapData d = src.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            byte[] row = new byte[d.Stride];
            for (int y = 0; y < r.Height; y++)
            {
                Marshal.Copy(IntPtr.Add(d.Scan0, y * d.Stride), row, 0, d.Stride);
                for (int x = 0; x < r.Width; x++)
                {
                    byte b = row[x * 3], g = row[x * 3 + 1], rr = row[x * 3 + 2];
                    byte m = b < g ? b : g; if (rr < m) m = rr;
                    ink[y * r.Width + x] = m;
                }
            }
        }
        finally { src.UnlockBits(d); }
        return ink;
    }

    // Splits a cell into glyphs by column projection: a run of columns that
    // each hold at least one ink pixel is one glyph. Returns absolute boxes as
    // {x0, x1, y0, y1}, inclusive. The stat font is upright and well spaced,
    // so neighbouring digits do not share a column.
    public static List<int[]> Segment(Bitmap src, Rectangle r, int cut)
    {
        r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        byte[] ink = InkMap(src, r);
        int w = r.Width, h = r.Height;
        bool[] col = new bool[w];
        for (int x = 0; x < w; x++)
            for (int y = 0; y < h; y++)
                if (ink[y * w + x] >= cut) { col[x] = true; break; }

        var boxes = new List<int[]>();
        int start = -1;
        for (int x = 0; x <= w; x++)
        {
            bool on = x < w && col[x];
            if (on && start < 0) start = x;
            if (!on && start >= 0)
            {
                int y0 = h, y1 = -1;
                for (int y = 0; y < h; y++)
                    for (int xx = start; xx < x; xx++)
                        if (ink[y * w + xx] >= cut) { if (y < y0) y0 = y; if (y > y1) y1 = y; break; }
                boxes.Add(new int[] { r.X + start, r.X + x - 1, r.Y + y0, r.Y + y1 });
                start = -1;
            }
        }
        return boxes;
    }

    // Resamples one glyph into a fixed W x H grid of ink values. Scaled by the
    // glyph's *height* and centred horizontally, rather than stretched to fill
    // the box: stretching would turn a "1" into a solid block, and the width
    // of a glyph is part of what identifies it.
    public static float[] Vector(Bitmap src, int[] box, int W, int H, int floor)
    {
        int bw = box[1] - box[0] + 1, bh = box[3] - box[2] + 1;
        Rectangle r = new Rectangle(box[0] - 1, box[2] - 1, bw + 2, bh + 2);
        r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        byte[] ink = InkMap(src, r);
        float[] v = new float[W * H];
        double s = (double)H / bh;                 // source px -> grid px
        double offX = (W - bw * s) / 2.0;
        for (int gy = 0; gy < H; gy++)
            for (int gx = 0; gx < W; gx++)
            {
                double sx = (gx + 0.5 - offX) / s - 0.5 + (box[0] - r.X);
                double sy = (gy + 0.5) / s - 0.5 + (box[2] - r.Y);
                if (sx < -0.5 || sx > r.Width - 0.5) continue;
                int x0 = (int)Math.Floor(sx), y0 = (int)Math.Floor(sy);
                double fx = sx - x0, fy = sy - y0;
                double acc = 0;
                for (int dy = 0; dy <= 1; dy++)
                    for (int dx = 0; dx <= 1; dx++)
                    {
                        int xx = Math.Min(Math.Max(x0 + dx, 0), r.Width - 1);
                        int yy = Math.Min(Math.Max(y0 + dy, 0), r.Height - 1);
                        double wgt = (dx == 0 ? 1 - fx : fx) * (dy == 0 ? 1 - fy : fy);
                        acc += wgt * ink[yy * r.Width + xx];
                    }
                double val = (acc - floor) / (255.0 - floor);
                v[gy * W + gx] = (float)(val < 0 ? 0 : val > 1 ? 1 : val);
            }
        return v;
    }

    // Per scanline, how many pixels in rect are white (darkest channel at or
    // above cut). Used to find the role icons down the left edge of the table.
    public static int[] WhiteRowCounts(Bitmap src, Rectangle r, int cut)
    {
        r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        byte[] ink = InkMap(src, r);
        int[] counts = new int[r.Height];
        for (int y = 0; y < r.Height; y++)
            for (int x = 0; x < r.Width; x++)
                if (ink[y * r.Width + x] >= cut) counts[y]++;
        return counts;
    }

    // Per column, how many pixels in rect are dark (brightest channel at or
    // below cut). Used to find the column labels printed in the header bar.
    public static int[] DarkColumnCounts(Bitmap src, Rectangle r, int cut)
    {
        r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        int[] counts = new int[r.Width];
        BitmapData d = src.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            byte[] row = new byte[d.Stride];
            for (int y = 0; y < r.Height; y++)
            {
                Marshal.Copy(IntPtr.Add(d.Scan0, y * d.Stride), row, 0, d.Stride);
                for (int x = 0; x < r.Width; x++)
                {
                    byte b = row[x * 3], g = row[x * 3 + 1], rr = row[x * 3 + 2];
                    byte m = b > g ? b : g; if (rr > m) m = rr;
                    if (m <= cut) counts[x]++;
                }
            }
        }
        finally { src.UnlockBits(d); }
        return counts;
    }

    // Counts banner-coloured pixels in rect: {gold, red}. Gold is any amber to
    // olive hue - green may be slightly *above* red, which the original
    // BannerColourCounts rejected outright, so every pixel of the dark-gold
    // VICTORY was thrown away. Grey, blue and near-black pixels count as
    // neither.
    public static int[] BannerCounts(Bitmap src, Rectangle r)
    {
        r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
        int gold = 0, red = 0;
        BitmapData d = src.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        try
        {
            byte[] row = new byte[d.Stride];
            for (int y = 0; y < r.Height; y++)
            {
                Marshal.Copy(IntPtr.Add(d.Scan0, y * d.Stride), row, 0, d.Stride);
                for (int x = 0; x < r.Width; x++)
                {
                    int b = row[x * 3], g = row[x * 3 + 1], rr = row[x * 3 + 2];
                    int max = Math.Max(rr, Math.Max(g, b)), min = Math.Min(rr, Math.Min(g, b));
                    if (max < 40 || max - min < 20) continue;
                    if (b >= 0.65 * Math.Min(rr, g)) continue;
                    double gr = g / (double)Math.Max(1, rr);
                    if (gr >= 0.55 && gr <= 1.30) gold++;
                    else if (gr < 0.42 && rr == max) red++;
                }
            }
        }
        finally { src.UnlockBits(d); }
        return new int[] { gold, red };
    }

    public static float[] Mean(List<float[]> vs)
    {
        float[] m = new float[vs[0].Length];
        foreach (float[] v in vs) for (int i = 0; i < m.Length; i++) m[i] += v[i];
        for (int i = 0; i < m.Length; i++) m[i] /= vs.Count;
        return m;
    }

    public static double Distance(float[] a, float[] b)
    {
        double s = 0;
        for (int i = 0; i < a.Length; i++) { double d = a[i] - b[i]; s += d * d; }
        return Math.Sqrt(s / a.Length);
    }
}
'@
}

# ---------------------------------------------------------------------------
# Cells and glyphs
# ---------------------------------------------------------------------------

# Column projection splits glyphs only where a column is entirely ink-free.
# Antialiasing leaves faint ink in the 1px gap between digits, so at a loose
# cutoff of 110 about one glyph in 25 came out fused to its neighbour (widths
# of 23-25px for two digits). At 220 the gaps open up: across 2,126 cells
# every glyph measured either 4-5px (a "1") or 9-12px (any other digit), and
# the glyph count matched the stored value's digit count on 1,974 of 1,982.
$script:GlyphCut = 220
$script:GlyphW = 16      # grid a glyph is resampled into; digits are ~11x15
$script:GlyphH = 20
$script:GlyphFloor = 60  # ink below this is background, after resampling

# Reading area for one cell. Its width comes from the layout, which sizes it
# to the real column spacing (60px for E/A/D and 116px for DMG/H/MIT on a 5v5
# table, less on a tighter 6v6 one). It is wider and taller than the digits
# themselves so a row centre a few pixels off cannot clip a glyph; anything
# else the extra margin catches is discarded by Select-NumberGlyphs.
$script:ReadHeightRatio = 0.6

function Get-StatReadRect {
    param($Layout, $Row, [string]$Column)
    $wide = $Column -in @('Damage', 'Healing', 'Mitigated')
    $w = [int]$(if ($wide) { $Layout.WideReadWidth } else { $Layout.NarrowReadWidth })
    $h = [int]($Row.RowHeight * $script:ReadHeightRatio)
    New-Rect ([int]($Layout.Columns[$Column] - $w / 2)) ([int]($Row.CenterY - $h / 2)) $w $h
}

# Digit height as a fraction of the row height. It is not a fixed size: 5v5
# rows are 88px with 15px digits, 6v6 rows 75px with 13px digits - 0.17 both
# times. A fixed 15px threw out every "1" in 6v6 matches (11px at the strict
# cutoff) and read 11,371 as 3, without flagging it.
$script:DigitHeightRatio = 0.17

function Get-StatGlyphs {
    <#
      .SYNOPSIS
      Returns the digit glyphs of the number in a cell, left to right, as
      {x0,x1,y0,y1} boxes - or an empty array for a cell showing no value.

      .DESCRIPTION
      The read area is deliberately generous, and on held-out captures the
      generosity is exactly what went wrong: the last digit of the column to
      the left arriving on the front of the number (9,485 read as 39,485), and
      the edge of a background graphic or a row border read as junk digits.
      Three rules keep only the number itself:

        - digit height: within 75-135% of the font's height for this row size
          (see DigitHeightRatio). The thousands comma is the only short glyph,
          and is dropped.
        - not clipped: a glyph touching the top or bottom of the area belongs
          to something above or below the row.
        - one cluster: glyphs up to 20px apart belong to one number, and the
          cluster nearest the cell's centre is the number. The font is
          tabular - a "1" is narrow but sits in a full-width slot - so two
          1s end up ~9px apart; an 8px limit split "11" into two numbers and
          read it as 1, on 300+ held-out cells. The neighbouring column's
          value is never closer than ~40px.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [System.Drawing.Rectangle]$Rect, [double]$Scale = 1.0, [int]$Cut = $script:GlyphCut)

    $boxes = @([OwDigits]::Segment($Bitmap, $Rect, $Cut))
    if ($boxes.Count -eq 0) { return , @() }

    # The read area is a fixed fraction of the row's height, so it carries the
    # row size in with it.
    $h = $Rect.Height / $script:ReadHeightRatio * $script:DigitHeightRatio
    $kept = @()
    foreach ($b in $boxes) {
        $bh = $b[3] - $b[2] + 1
        if ($b[2] -le $Rect.Y -or $b[3] -ge $Rect.Bottom - 1) { continue }
        $isDigit = $bh -ge 0.75 * $h -and $bh -le 1.35 * $h
        $isComma = $bh -lt 0.6 * $h -and ($b[1] - $b[0] + 1) -le 0.5 * $h
        if ($isDigit -or $isComma) { $kept += , @($b[0], $b[1], $b[2], $b[3], [int]$isDigit) }
    }
    if ($kept.Count -eq 0) { return , @() }
    $kept = @($kept | Sort-Object { $_[0] })

    # @(, x) not @(x): a box is itself an array, and @(x) would unroll it into
    # five loose numbers - which silently dropped the leading digit of every
    # number until it was caught (1,903 read as 903).
    $clusters = @(); $current = @(, $kept[0])
    for ($i = 1; $i -lt $kept.Count; $i++) {
        if ($kept[$i][0] - $kept[$i - 1][1] -gt 20 * $Scale) { $clusters += , $current; $current = @() }
        $current += , $kept[$i]
    }
    $clusters += , $current

    $centre = $Rect.X + $Rect.Width / 2.0
    $best = $null; $bestOff = [double]::MaxValue
    foreach ($c in $clusters) {
        $digits = @($c | Where-Object { $_[4] -eq 1 })
        if ($digits.Count -eq 0) { continue }
        $off = [Math]::Abs((($c[0][0] + $c[-1][1]) / 2.0) - $centre)
        if ($off -lt $bestOff) { $bestOff = $off; $best = $digits }
    }
    if (-not $best) { return , @() }
    , @($best | ForEach-Object { , [int[]]@($_[0], $_[1], $_[2], $_[3]) })
}

function Get-GlyphVector {
    param([System.Drawing.Bitmap]$Bitmap, [int[]]$Box)
    [OwDigits]::Vector($Bitmap, $Box, $script:GlyphW, $script:GlyphH, $script:GlyphFloor)
}

# ---------------------------------------------------------------------------
# Templates and classification
# ---------------------------------------------------------------------------

# One averaged glyph per digit, built from your own captures by
# Build-DigitTemplates.ps1. They are resampled to a fixed grid by height, so
# they don't depend on screen resolution.
$script:DigitTemplatesPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'assets\digit-templates.json'
$script:DigitTemplateCache = $null

function Import-DigitTemplates {
    param([string]$Path = $script:DigitTemplatesPath)
    if ($script:DigitTemplateCache) { return $script:DigitTemplateCache }
    if (-not (Test-Path $Path)) { return $null }
    $raw = Get-Content $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    $templates = @{}
    foreach ($d in 0..9) { $templates[$d] = [float[]]@($raw.Digits."$d") }
    $script:DigitTemplateCache = $templates
    $templates
}

function Export-DigitTemplates {
    param([hashtable]$Templates, [hashtable]$Counts, [string]$Path = $script:DigitTemplatesPath)
    $digits = [ordered]@{}
    foreach ($d in 0..9) { $digits["$d"] = @($Templates[$d] | ForEach-Object { [Math]::Round([double]$_, 4) }) }
    [ordered]@{
        Comment = "Averaged stat-font glyphs, one per digit, resampled to a $($script:GlyphW)x$($script:GlyphH) grid. Rebuild with capture\Build-DigitTemplates.ps1."
        Width   = $script:GlyphW
        Height  = $script:GlyphH
        Samples = $Counts
        Digits  = $digits
    } | ConvertTo-Json -Depth 4 -Compress | Set-Content -Path $Path -Encoding UTF8
    $script:DigitTemplateCache = $null
}

function Get-DigitMatch {
    # Nearest template, how far it is, and how far ahead of the runner-up.
    param([float[]]$Vector, [hashtable]$Templates)
    $best = -1; $bestD = [double]::MaxValue; $second = [double]::MaxValue
    foreach ($d in 0..9) {
        $dist = [OwDigits]::Distance($Vector, $Templates[$d])
        if ($dist -lt $bestD) { $second = $bestD; $bestD = $dist; $best = $d }
        elseif ($dist -lt $second) { $second = $dist }
    }
    [PSCustomObject]@{ Digit = $best; Distance = $bestD; Margin = $second - $bestD }
}

# A glyph further than this from its nearest template, or nearer than this to
# its runner-up, isn't trusted. Set from the held-out evaluation in the README.
$script:DigitMaxDistance = 0.30
$script:DigitMinMargin   = 0.05

function Read-StatCell {
    <#
      .SYNOPSIS
      Reads one stat cell. Returns { Value, Confident, Glyphs, Worst, Margin }.

      .DESCRIPTION
      No bright glyph means the cell shows Overwatch's dimmed grey zero. That
      is checked rather than assumed: if a looser cutoff then finds glyphs, the
      cell is only accepted as zero when they read as a single "0" - otherwise
      something is covering it (a perk tooltip left open, in practice) and the
      cell is reported as unread rather than recorded as a confident 0.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [System.Drawing.Rectangle]$Rect, [double]$Scale, [hashtable]$Templates)

    $glyphs = Get-StatGlyphs -Bitmap $Bitmap -Rect $Rect -Scale $Scale
    if ($glyphs.Count -eq 0) {
        $dim = Get-StatGlyphs -Bitmap $Bitmap -Rect $Rect -Scale $Scale -Cut 120
        if ($dim.Count -eq 0) { return [PSCustomObject]@{ Value = 0; Confident = $true; Glyphs = 0; Worst = 0.0; Margin = 9.0 } }
        $looksZero = $dim.Count -eq 1 -and (Get-DigitMatch -Vector (Get-GlyphVector -Bitmap $Bitmap -Box $dim[0]) -Templates $Templates).Digit -eq 0
        return [PSCustomObject]@{ Value = 0; Confident = $looksZero; Glyphs = 0; Worst = 0.0; Margin = 9.0 }
    }

    $text = ''; $worst = 0.0; $margin = 9.0
    foreach ($box in $glyphs) {
        $m = Get-DigitMatch -Vector (Get-GlyphVector -Bitmap $Bitmap -Box $box) -Templates $Templates
        $text += "$($m.Digit)"
        if ($m.Distance -gt $worst) { $worst = $m.Distance }
        if ($m.Margin -lt $margin) { $margin = $m.Margin }
    }
    [PSCustomObject]@{
        Value     = [int]$text
        Confident = ($worst -le $script:DigitMaxDistance -and $margin -ge $script:DigitMinMargin)
        Glyphs    = $glyphs.Count
        Worst     = $worst
        Margin    = $margin
    }
}

function Read-AllStatsFromDigits {
    <#
      .SYNOPSIS
      Reads every stat cell on the scoreboard. Same output as Read-AllStats:
      one { Stats, Unread } per row, so the two are interchangeable.

      .DESCRIPTION
      A cell the recogniser isn't sure of is still given its best reading,
      but listed in Unread so the dashboard flags it for checking instead of
      presenting it as fact. That replaces the old behaviour of storing 0,
      which is where the "0 deaths" on matches with 8 or 10 came from.
    #>
    param([System.Drawing.Bitmap]$Bitmap, $Layout, [hashtable]$Templates)

    $out = @()
    foreach ($row in $Layout.Rows) {
        $stats = [ordered]@{}; $unread = @()
        foreach ($col in $Layout.Columns.Keys) {
            $rect = Get-StatReadRect -Layout $Layout -Row $row -Column $col
            $cell = Read-StatCell -Bitmap $Bitmap -Rect $rect -Scale $Layout.Scale -Templates $Templates
            $stats[$col] = $cell.Value
            if (-not $cell.Confident) { $unread += $col }
        }
        $out += [PSCustomObject]@{ Stats = $stats; Unread = @($unread) }
    }
    , $out
}
