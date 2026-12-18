# Import-HeroSamples.ps1
#
# Builds the hero-portrait sample library from your own captures.
#
#   powershell -ExecutionPolicy Bypass -File "capture\Import-HeroSamples.ps1"
#
# Why this exists: the reference art in assets/heroes is framed differently
# from the scoreboard tile, and for some heroes the gap is wide enough to lose
# the match outright. Juno's portrait scored 1.492 against Jetpack Cat's 1.490
# - a literal cat winning by 0.002 - so 31 of Lisse's Juno games were logged as
# Jetpack Cat. A crop from the game itself has no such gap.
#
# The labels come from the game, not from guesswork: the post-match panel
# prints the capturing player's own hero as text, so for their row we know the
# answer independently of the portrait. Every capture therefore yields one
# reliable sample, and heroes you play often build up several.
#
# Heroes only your teammates play can't be labelled this way. For those,
# correct the hero once in the dashboard and the next database pull saves the
# crop here too.
#
# Options:
#   -MinScore   how sure the panel read has to be (default 0.7)
#   -MaxPerHero cap on samples kept per hero (default 6)
#   -Force      re-examine captures already sampled

[CmdletBinding()]
param(
    [double]$MinScore = 0.7,
    [int]$MaxPerHero = 6,
    [switch]$Force,
    [switch]$Quiet
)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\MatchLog.ps1"

$heroNames = @($HeroRoles.Keys | ForEach-Object { $HeroRoles[$_] })
New-Item -ItemType Directory -Force -Path $HeroSamplesPath | Out-Null

$loggedMatches = @(Import-MatchLog -Path $MatchesJsonPath)
if ($loggedMatches.Count -eq 0) { Write-Host "No matches logged yet." -ForegroundColor Yellow; exit 0 }

# Folder names can't hold every character a hero name can ("Soldier: 76").
function Get-SampleFolder([string]$Hero) {
    Join-Path $HeroSamplesPath ($Hero.Replace(': ', '-').Replace(' ', '_'))
}

$counts = @{}
foreach ($folder in (Get-ChildItem -Path $HeroSamplesPath -Directory -ErrorAction SilentlyContinue)) {
    $counts[$folder.Name] = @(Get-ChildItem -Path $folder.FullName -Filter *.png).Count
}

$added = 0; $labelled = 0; $skipped = 0
foreach ($match in $loggedMatches) {
    if ($match.Excluded) { continue }
    $owner = @($match.Players | Where-Object { $_.Name -eq $OwnerPlayer })
    if ($owner.Count -ne 1) { continue }

    $path = Join-Path $ScreenshotsDir $match.Screenshot
    if (-not (Test-Path $path)) { continue }

    $bitmap = Get-BitmapFromFile -Path $path
    try {
        $panel = Read-OwnHeroFromPanel -Bitmap $bitmap -HeroNames $heroNames
        if ($panel.Hero -eq 'Unknown' -or $panel.Score -lt $MinScore) { $skipped++; continue }
        $labelled++

        $folder = Get-SampleFolder $panel.Hero
        $key = Split-Path -Leaf $folder
        if (-not $Force -and ($counts[$key] -ge $MaxPerHero)) { continue }

        $target = Join-Path $folder ("{0}-slot{1}.png" -f [System.IO.Path]::GetFileNameWithoutExtension($match.Screenshot), $owner[0].Slot)
        if ((Test-Path $target) -and -not $Force) { continue }

        $layout = Find-ScoreboardLayout -Bitmap $bitmap
        if (-not $layout) { continue }
        $row = $layout.Rows[$owner[0].Slot - 1]

        New-Item -ItemType Directory -Force -Path $folder | Out-Null
        Save-PortraitCrop -Bitmap $bitmap -Rect $row.Portrait -Path $target

        $counts[$key] = ($counts[$key] | ForEach-Object { $_ }) + 1
        if (-not $counts[$key]) { $counts[$key] = 1 }
        $added++
    }
    finally { $bitmap.Dispose() }
}

if (-not $Quiet) {
    Write-Host "Panel named the hero in $labelled capture(s); $skipped too unclear to use." -ForegroundColor DarkGray
    Write-Host "Added $added new sample(s)." -ForegroundColor Green
    $folders = @(Get-ChildItem -Path $HeroSamplesPath -Directory -ErrorAction SilentlyContinue)
    Write-Host "Samples now cover $($folders.Count) hero(es):" -ForegroundColor Cyan
    foreach ($folder in ($folders | Sort-Object Name)) {
        Write-Host ("  {0,-16} {1}" -f $folder.Name, @(Get-ChildItem -Path $folder.FullName -Filter *.png).Count) -ForegroundColor DarkGray
    }
}
