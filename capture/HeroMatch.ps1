# HeroMatch.ps1
#
# Identifies which hero a player is on from the portrait next to their name,
# and which role they queued as from the glyph at the far left of the row.
#
# The previous version compared raw 16x16 RGB thumbnails and was close to
# random. Two reasons, both fixed here:
#
#   1. Reference art in assets/heroes is transparent-background PNG, which
#      GDI+ renders as *black* when drawn onto a new bitmap. Scoreboard
#      portraits sit on saturated team blue or red. So most of what the
#      comparison measured was background, not face, and it reliably picked
#      whichever hero happened to share an overall tint. Now only the opaque
#      pixels of the reference take part in the comparison.
#
#   2. Raw RGB distance is dominated by brightness and tint. Both sides are
#      now normalised to zero mean and unit variance per channel, so what gets
#      compared is the structure of the portrait.
#
# Role is read straight off the row instead of being inferred from the matched
# hero, which makes it independent evidence: it both narrows the candidate
# list and gives a way to reject a match that contradicts the icon.

. "$PSScriptRoot\Imaging.ps1"

$script:ThumbSize = 24

# Mean squared distance above which a portrait is called Unknown rather than
# guessed at.
#
# Kept loose on purpose. Over 90 artwork matches the panel confirmed correct,
# the worst scored 1.40 and the confirmed-wrong ones started at 1.47, which
# argues for about 1.43 - but those labels only cover the capturing player's
# own hero pool. Applied globally, 1.43 pushed 46 Brigitte rows, 16 Lucio and
# 10 Mercy into Unknown: heroes whose artwork simply aligns less well, and
# which were being identified correctly at 1.45-1.50.
#
# So the catch-all problem is not solved by a threshold. Emre's artwork won
# Lisse's Reaper rows at 1.21 against Reaper's own 1.48 - a wide margin for
# the wrong answer, which no distance or margin rule can catch. Only an
# in-game sample fixes that, and does so exactly.
$script:HeroMatchThreshold = 1.55

# Fraction trimmed off each edge of the *reference* art before thumbprinting.
#
# Left at zero deliberately. The scoreboard tile is framed tighter than the
# reference portraits, and trimming the reference does raise precision on
# rows we can label independently - 94.7% -> 98.7% over 76 of them (see
# Read-OwnHeroFromPanel for where those labels come from). But the labelled
# rows only cover the capturing player's own hero pool, and over a wider
# sample the same change moved 21 Moira rows and 7 Mercy rows to answers there
# is no evidence for. A global knob is the wrong instrument when only some
# heroes are framed wrongly; per-hero in-game samples fix those directly and
# disturb nothing else. See $HeroSamplesPath below.
$script:HeroReferenceInset = 0.0

# A portrait has to beat the runner-up by this much to be named. Kept low: it
# is only a guard against a coin-flip now that in-game samples do the real
# work, and a stricter value suppressed correct low-confidence answers (Zarya,
# Bastion, Mercy) for no measurable gain. The case it exists for had the top
# two separated by 0.002 - noise choosing which hero got recorded.
$script:HeroMinMargin = 0.015

# How close an in-game *sample* has to be to count at all.
#
# Samples are far stronger evidence than artwork when they are right - the same
# hero's tile matches one at a distance of about 0.002 - but they carry a
# systematic advantage that has to be contained: being screenshots themselves,
# they share the scoreboard's lighting and background with every tile, so a
# hero that has samples scores better against *any* tile than a hero
# represented only by artwork. Left unchecked that let Emre's six samples
# absorb around 80 rows of Bastion, Genji, Mei, Venture and Sombra.
#
# A correct sample match is ~0.002 and a wrong one is upwards of 1.2, so a cap
# anywhere in between removes the bleed at no cost.
$script:HeroSampleMaxDistance = 0.6

function Initialize-HeroLibrary {
    <#
      .SYNOPSIS
      Loads every hero PNG and precomputes its masked, normalised thumbprint.

      .PARAMETER HeroSamplesPath
      Folder of real scoreboard crops, one subfolder per hero, added as extra
      references for that hero.

      .DESCRIPTION
      Reference art and scoreboard tiles are not framed identically, and for
      some heroes the gap is wide enough to lose: Juno's portrait was scoring
      1.492 against Jetpack Cat's 1.490 - a literal cat winning by 0.002 - and
      so 31 of Lisse's Juno games were recorded as Jetpack Cat.

      A crop taken from the game itself has no such gap. Samples are the same
      compounding trick as the name aliases: confirm a hero once in the
      dashboard and every later capture of it matches on a sample rather than
      on artwork.
    #>
    param([string]$HeroAssetsPath, $HeroRoles, [string]$HeroSamplesPath)

    $library = @()
    foreach ($file in Get-ChildItem -Path $HeroAssetsPath -Filter *.png) {
        $bitmap = Get-BitmapFromFile -Path $file.FullName

        $name = ConvertTo-HeroName -FileBaseName $file.BaseName

        $mask = New-Object 'byte[]' ($script:ThumbSize * $script:ThumbSize)
        $inset = $script:HeroReferenceInset
        $dx = [int]($bitmap.Width * $inset); $dy = [int]($bitmap.Height * $inset)
        $rect = New-Rect $dx $dy ($bitmap.Width - 2 * $dx) ($bitmap.Height - 2 * $dy)
        $print = [OwImaging]::Thumbprint($bitmap, $rect, $script:ThumbSize, $mask)
        [OwImaging]::Normalise($print, $mask, $script:ThumbSize)
        $bitmap.Dispose()

        $opaque = 0
        foreach ($m in $mask) { if ($m -ge 128) { $opaque++ } }
        if ($opaque -lt 40) { continue }   # empty or near-empty art

        $library += [PSCustomObject]@{
            Name       = $name
            Role       = (Get-HeroRole -HeroName $name -HeroRoles $HeroRoles)
            Thumbprint = $print
            Mask       = $mask
            Kind       = "Art"
        }
    }

    if ($library.Count -eq 0) { throw "No hero reference images found in $HeroAssetsPath" }

    # Scoreboard crops confirmed to be a given hero. No inset: these are
    # already in the game's own framing, which is the whole point of them.
    if ($HeroSamplesPath -and (Test-Path $HeroSamplesPath)) {
        foreach ($folder in Get-ChildItem -Path $HeroSamplesPath -Directory) {
            $name = $folder.Name.Replace('_', ' ').Replace('-', ': ')
            $role = Get-HeroRole -HeroName $name -HeroRoles $HeroRoles
            foreach ($file in Get-ChildItem -Path $folder.FullName -Filter *.png) {
                $bitmap = Get-BitmapFromFile -Path $file.FullName
                $mask = New-Object 'byte[]' ($script:ThumbSize * $script:ThumbSize)
                $rect = New-Rect 0 0 $bitmap.Width $bitmap.Height
                $print = [OwImaging]::Thumbprint($bitmap, $rect, $script:ThumbSize, $mask)
                # A scoreboard crop is fully opaque, so every pixel counts;
                # force the mask rather than relying on an alpha channel.
                for ($i = 0; $i -lt $mask.Length; $i++) { $mask[$i] = 255 }
                [OwImaging]::Normalise($print, $mask, $script:ThumbSize)
                $bitmap.Dispose()
                $library += [PSCustomObject]@{
                    Name = $name; Role = $role; Thumbprint = $print; Mask = $mask
                    Kind = "Sample"
                }
            }
        }
    }

    $library
}

function Save-PortraitCrop {
    <#
      .SYNOPSIS
      Writes exactly the given rectangle out as a PNG.

      .DESCRIPTION
      Deliberately not using OwImaging.Prepare, which pads the crop with a
      black margin for the OCR engine's benefit. A sample saved that way is
      framed differently from the live crop it is meant to match, which
      defeats the entire point of having samples.
    #>
    param([System.Drawing.Bitmap]$Bitmap, [System.Drawing.Rectangle]$Rect, [string]$Path)

    $crop = New-Object System.Drawing.Bitmap($Rect.Width, $Rect.Height)
    try {
        $g = [System.Drawing.Graphics]::FromImage($crop)
        $g.DrawImage($Bitmap, (New-Object System.Drawing.Rectangle(0, 0, $Rect.Width, $Rect.Height)), $Rect, [System.Drawing.GraphicsUnit]::Pixel)
        $g.Dispose()
        $crop.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    }
    finally { $crop.Dispose() }
}

function ConvertTo-HeroName {
    <#
      .SYNOPSIS
      Turns a portrait filename into the hero name used everywhere else.

      .DESCRIPTION
      Handles both portrait folders. Filenames use underscores for spaces, the
      OW-2d-portraits set suffixes every name with "_Hero", some arrive with
      decomposed accents (Torbjo + a combining diaeresis) that display as
      mojibake unless normalised, and a couple lost their accented letter
      entirely when the files were named ("L_cio" for Lúcio).
    #>
    param([string]$FileBaseName)

    $name = ($FileBaseName -replace '_Hero$', '' -replace '_', ' ').Normalize([Text.NormalizationForm]::FormC)
    switch ($name) {
        'Soldier 76' { 'Soldier: 76' }
        'Lucio'      { 'Lúcio' }
        'L cio'      { 'Lúcio' }
        default      { $name }
    }
}

function Get-HeroRole {
    param([string]$HeroName, $HeroRoles)
    if (-not $HeroRoles) { return "Unknown" }
    $key = ($HeroName -replace '[^A-Za-z0-9]', '').ToLowerInvariant()
    foreach ($role in $HeroRoles.Keys) {
        foreach ($h in $HeroRoles[$role]) {
            if (($h -replace '[^A-Za-z0-9]', '').ToLowerInvariant() -eq $key) { return $role }
        }
    }
    "Unknown"
}

function Get-HeroFromRegion {
    <#
      .SYNOPSIS
      Returns the closest-matching hero for a scoreboard portrait, or Unknown.

      .PARAMETER Role
      When known, restricts candidates to heroes of that role. The role glyph
      is far easier to read than the portrait, so this removes about two
      thirds of the wrong answers for free.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [System.Drawing.Rectangle]$Rect,
        [array]$Library,
        [string]$Role = "Unknown"
    )

    $print = [OwImaging]::Thumbprint($Bitmap, $Rect, $script:ThumbSize, $null)

    $candidates = if ($Role -ne "Unknown") {
        @($Library | Where-Object { $_.Role -eq $Role })
    } else { $Library }
    if ($candidates.Count -eq 0) { $candidates = $Library }

    # Score every reference, then keep only each hero's best. A hero can have
    # several references - the artwork plus any in-game samples - and without
    # collapsing them first, two references for the same hero look like two
    # rival candidates and the margin check throws the match away.
    $bestPerHero = @{}
    foreach ($hero in $candidates) {
        # Normalise the crop against each reference's own mask, so the mean and
        # variance are taken over exactly the pixels being compared.
        $probe = $print.Clone()
        [OwImaging]::Normalise($probe, $hero.Mask, $script:ThumbSize)
        $distance = [OwImaging]::Distance($probe, $hero.Thumbprint, $hero.Mask, $script:ThumbSize)

        # A sample only counts when it is a genuinely close match; see
        # $HeroSampleMaxDistance for why a loose one is worse than none.
        if ($hero.Kind -eq 'Sample' -and $distance -gt $script:HeroSampleMaxDistance) { continue }

        if (-not $bestPerHero.ContainsKey($hero.Name) -or $distance -lt $bestPerHero[$hero.Name]) {
            $bestPerHero[$hero.Name] = $distance
        }
    }

    $best = $null; $bestDistance = [double]::MaxValue; $runnerUp = [double]::MaxValue
    foreach ($name in $bestPerHero.Keys) {
        $distance = $bestPerHero[$name]
        if ($distance -lt $bestDistance) {
            $runnerUp = $bestDistance; $bestDistance = $distance; $best = $name
        }
        elseif ($distance -lt $runnerUp) { $runnerUp = $distance }
    }

    # A single candidate in the role has nothing to be compared against, so
    # there is no margin to judge and the distance has to stand alone.
    $margin = if ($runnerUp -eq [double]::MaxValue) { [double]::MaxValue } else { $runnerUp - $bestDistance }

    if ($bestDistance -gt $script:HeroMatchThreshold) {
        return [PSCustomObject]@{ Hero = "Unknown"; Distance = $bestDistance; Margin = 0.0 }
    }
    # Two references this close together means the portrait doesn't really look
    # like either, and whichever wins is decided by noise. Better to say so.
    if ($margin -lt $script:HeroMinMargin) {
        return [PSCustomObject]@{ Hero = "Unknown"; Distance = $bestDistance; Margin = [Math]::Round($margin, 3) }
    }
    [PSCustomObject]@{
        Hero     = $best
        Distance = $bestDistance
        Margin   = $(if ($margin -eq [double]::MaxValue) { 0.0 } else { $margin })
    }
}

# ---------------------------------------------------------------------------
# Role glyph
# ---------------------------------------------------------------------------

function Get-RoleFromRegion {
    <#
      .SYNOPSIS
      Classifies the white role glyph at the left of a row as Tank, DPS or
      Support.

      .DESCRIPTION
      The three glyphs are a shield, three vertical bars and a cross. Counting
      how many separate vertical runs of white pixels the glyph splits into
      picks out DPS immediately (three bars, three runs). Tank and Support
      both form one run, and are told apart by shape: the cross is a narrow
      stem with short arms, so its tallest column towers over its average
      column, while the shield is broad and fairly even.
    #>
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [System.Drawing.Rectangle]$Rect
    )

    $profile = [OwImaging]::WhiteColumnProfile($Bitmap, $Rect, 170)
    if ($profile.Length -eq 0) { return "Unknown" }

    $peak = ($profile | Measure-Object -Maximum).Maximum
    if ($peak -lt 3) { return "Unknown" }

    # A column counts as part of the glyph once it is a decent fraction of the
    # tallest one; this ignores antialiasing at the edges.
    $floor = [Math]::Max(2, [int]($peak * 0.30))
    $runs = 0; $inRun = $false
    $filled = @()
    foreach ($h in $profile) {
        if ($h -ge $floor) {
            if (-not $inRun) { $runs++; $inRun = $true }
            $filled += $h
        }
        else { $inRun = $false }
    }
    if ($filled.Count -eq 0) { return "Unknown" }

    if ($runs -ge 3) { return "DPS" }

    $mean = ($filled | Measure-Object -Average).Average
    if ($mean -le 0) { return "Unknown" }
    if (($peak / $mean) -ge 1.55) { return "Support" }
    "Tank"
}
