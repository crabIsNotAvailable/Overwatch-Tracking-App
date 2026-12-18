# Test-Accuracy.ps1
#
# Measures the reader against hand-transcribed ground truth for the captures
# in screenshots/. Run it after touching anything in the capture pipeline:
#
#   powershell -ExecutionPolicy Bypass -File "capture\Test-Accuracy.ps1"
#
# Prints a per-field score and a diff of everything it got wrong. -Verbose
# adds the raw OCR string behind each name so misreads can be diagnosed.

[CmdletBinding()]
param(
    # Start from an empty roster (other than the tracked players) so the score
    # reflects a cold start rather than names learned on a previous run.
    [switch]$KeepRoster,

    # Pre-load the roster with the correct names, simulating a user who has
    # confirmed everyone once in the dashboard. This measures the thing that
    # actually matters day to day: whether a name you have already corrected
    # gets recognised again from a fresh garbled read.
    [switch]$SeedNames
)

. "$PSScriptRoot\config.ps1"
. "$PSScriptRoot\Read-Scoreboard.ps1"

function Get-MapKey([string]$Text) {
    # OCR reads the "MODE | MAP" pipe as an I, so split on a lone separator
    # character with spaces on both sides rather than on any I in the name.
    if (-not $Text) { return "" }
    $parts = [regex]::Split($Text, '\s+[|I1lJ]\s+')
    ($parts[-1] -replace '[^A-Za-z0-9]', '').ToLowerInvariant()
}

$truth = Get-Content "$PSScriptRoot\testdata\ground-truth.json" -Raw -Encoding UTF8 | ConvertFrom-Json

$roster = if ($KeepRoster) { Import-Roster -Path $RosterJsonPath -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases }
          else { Import-Roster -Path (Join-Path $env:TEMP "ow-tracker-no-such-roster.json") -TrackedPlayers $TrackedPlayers -TrackedAliases $TrackedPlayerAliases }

if ($SeedNames) {
    foreach ($shot in $truth.Shots) {
        foreach ($p in $shot.Players) {
            if (-not $roster.ContainsKey($p.Name)) {
                $roster[$p.Name] = [PSCustomObject]@{
                    Name = $p.Name; Confirmed = $true; Tracked = $false
                    Sightings = 1; Aliases = [System.Collections.ArrayList]@()
                }
            }
        }
    }
    Write-Host "Roster seeded with $($roster.Count) confirmed names.`n" -ForegroundColor DarkGray
}

Write-Host "Loading hero library..." -ForegroundColor DarkGray
$heroLibrary = Initialize-HeroLibrary -HeroAssetsPath $HeroAssetsPath -HeroRoles $HeroRoles -HeroSamplesPath $HeroSamplesPath
Write-Host "Loaded $($heroLibrary.Count) hero portraits.`n" -ForegroundColor DarkGray

$script:score = @{}
$failures = @()

function Add-Score([string]$Field, [bool]$Ok) {
    if (-not $script:score.ContainsKey($Field)) { $script:score[$Field] = @{ Ok = 0; Total = 0 } }
    $script:score[$Field].Total++
    if ($Ok) { $script:score[$Field].Ok++ }
}

foreach ($shot in $truth.Shots) {
    $path = Join-Path (Join-Path (Split-Path -Parent $PSScriptRoot) "screenshots") $shot.File
    if (-not (Test-Path $path)) { Write-Host "[skip] $($shot.File) not found" -ForegroundColor Yellow; continue }

    Write-Host "=== $($shot.File) ===" -ForegroundColor Cyan
    $bitmap = Get-BitmapFromFile -Path $path
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $result = Read-Scoreboard -Bitmap $bitmap -Roster $roster -HeroLibrary $heroLibrary
    $sw.Stop()
    $bitmap.Dispose()

    if (-not $result) {
        Write-Host "  NO SCOREBOARD DETECTED" -ForegroundColor Red
        continue
    }
    Write-Host ("  read in {0:n1}s" -f ($sw.ElapsedMilliseconds / 1000)) -ForegroundColor DarkGray

    $mapOk = (Get-MapKey $result.Map) -eq (Get-MapKey $shot.Map)
    Add-Score "Map" $mapOk
    if (-not $mapOk) { $failures += "  Map: got '$($result.Map)' want '$($shot.Map)'" }

    $durOk = [Math]::Abs($result.DurationSeconds - $shot.DurationSeconds) -le 2
    Add-Score "Duration" $durOk
    if (-not $durOk) { $failures += "  Duration: got $($result.DurationSeconds)s want $($shot.DurationSeconds)s" }

    $outOk = $result.Outcome -eq $shot.Outcome
    Add-Score "Outcome" $outOk
    if (-not $outOk) { $failures += "  Outcome: got '$($result.Outcome)' want '$($shot.Outcome)'" }

    for ($i = 0; $i -lt $shot.Players.Count; $i++) {
        $want = $shot.Players[$i]
        $got = $result.Players | Where-Object { $_.Slot -eq ($i + 1) }
        if (-not $got) { $failures += "  slot $($i+1): missing"; continue }

        $nameOk = $got.Name.ToUpperInvariant() -eq $want.Name.ToUpperInvariant()
        Add-Score "Name" $nameOk
        if (-not $nameOk) {
            $extra = if ($VerbosePreference -eq 'Continue') { " [raw '$($got.NameRaw)' conf=$($got.NameConfidence)]" } else { "" }
            $failures += "  slot $($i+1) Name: got '$($got.Name)' want '$($want.Name)'$extra"
        }

        Add-Score "Team" ($got.Team -eq $want.Team)

        $roleOk = $got.Role -eq $want.Role
        Add-Score "Role" $roleOk
        if (-not $roleOk) { $failures += "  slot $($i+1) Role: got '$($got.Role)' want '$($want.Role)'" }

        if ($want.Hero) {
            $heroOk = $got.Hero -eq $want.Hero
            Add-Score "Hero" $heroOk
            if (-not $heroOk) { $failures += "  slot $($i+1) Hero: got '$($got.Hero)' (d=$($got.HeroDistance)) want '$($want.Hero)'" }
        }

        foreach ($stat in @("Elims", "Assists", "Deaths", "Damage", "Healing", "Mitigated")) {
            $ok = [int]$got.$stat -eq [int]$want.$stat
            Add-Score $stat $ok
            if (-not $ok) { $failures += "  slot $($i+1) ($($want.Name)) ${stat}: got $($got.$stat) want $($want.$stat)" }
        }
    }
    Write-Host ""
}

Write-Host "--- Accuracy ---" -ForegroundColor Cyan
$statFields = @("Elims", "Assists", "Deaths", "Damage", "Healing", "Mitigated")
$order = @("Map", "Duration", "Outcome", "Name", "Team", "Role", "Hero") + $statFields
foreach ($field in $order) {
    if (-not $script:score.ContainsKey($field)) { continue }
    $s = $script:score[$field]
    $pct = if ($s.Total) { 100.0 * $s.Ok / $s.Total } else { 0 }
    $colour = if ($pct -ge 95) { "Green" } elseif ($pct -ge 75) { "Yellow" } else { "Red" }
    Write-Host ("  {0,-10} {1,3}/{2,-3} {3,5:n1}%" -f $field, $s.Ok, $s.Total, $pct) -ForegroundColor $colour
}

$statOk = ($statFields | ForEach-Object { $script:score[$_].Ok } | Measure-Object -Sum).Sum
$statTotal = ($statFields | ForEach-Object { $script:score[$_].Total } | Measure-Object -Sum).Sum
if ($statTotal) {
    Write-Host ("  {0,-10} {1,3}/{2,-3} {3,5:n1}%" -f "ALL STATS", $statOk, $statTotal, (100.0 * $statOk / $statTotal)) -ForegroundColor Cyan
}

if ($failures) {
    Write-Host "`n--- Misses ---" -ForegroundColor Yellow
    $failures | ForEach-Object { Write-Host $_ -ForegroundColor DarkYellow }
}
