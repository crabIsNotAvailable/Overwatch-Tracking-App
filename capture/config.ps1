# Shared configuration for the Overwatch match tracker.
# Dot-source this from other scripts: . "$PSScriptRoot\config.ps1"
#
# Note there are no crop coordinates in here any more. The scoreboard is a
# centred table whose width changes with how many perk icons the rows show, so
# fixed pixel positions were wrong about half the time. capture/Layout.ps1
# now finds the table in each screenshot and derives every region from its
# own edges - which also means other resolutions work without recalibration.

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
$RootDir          = Split-Path -Parent $PSScriptRoot
$ScreenshotsDir   = Join-Path $RootDir "screenshots"
$DataDir          = Join-Path $RootDir "data"
$MatchesJsonPath  = Join-Path $DataDir "matches.json"
$RosterJsonPath   = Join-Path $DataDir "roster.json"
$DashboardDir     = Join-Path $RootDir "dashboard"
# The dashboard is a Vite project now; files the capture scripts generate go in
# its public folder, which Vite serves and copies into the build untouched.
$DashboardPublicDir = Join-Path $DashboardDir "public"
# The hosted dashboard, for the tray icon's "Open dashboard" item. Leave empty
# to hide that item. e.g. 'https://overwatch-tracking-app.vercel.app'
$DashboardUrl     = ''
# No longer written - the dashboard reads the database (capture\firebase\sync.mjs).
# Kept only because the scripts still pass it to Export-DashboardData.
$DataJsPath       = Join-Path $DashboardPublicDir "data.js"
$HeroAssetsPath   = Join-Path $RootDir "assets\heroes"
# Scoreboard crops confirmed to be a given hero - in the game's own framing,
# so they match far better than the reference art for some heroes.
$HeroSamplesPath  = Join-Path $RootDir "assets\hero-samples"

# -WhatIf:$false so a dry run of a scan does not report creating these; they
# are setup, not part of the operation being previewed.
New-Item -ItemType Directory -Force -Path $ScreenshotsDir -WhatIf:$false | Out-Null
New-Item -ItemType Directory -Force -Path $DataDir -WhatIf:$false | Out-Null

# Folder Overwatch itself saves screenshots to when you press its own
# screenshot key (Settings > Controls > Miscellaneous > Screenshot - bind one
# if it's currently empty).
$OverwatchScreenshotsDir = "C:\Users\Martin\Documents\Overwatch\ScreenShots\Overwatch"

# ---------------------------------------------------------------------------
# The people this tracker is actually about.
#
# These get their own section of the dashboard, and the name matcher treats
# them specially: because you see them every game, a garbled read only has to
# be roughly right to snap back to the correct name. Everyone else is still
# recorded, just under whatever the OCR made of them until you correct it in
# the dashboard.
#
# Spell these exactly as they appear on the scoreboard.
# ---------------------------------------------------------------------------
$TrackedPlayers = @("CrabisBad", "Lisse", "Bennern")

# Whose games these are - used as the default "me" throughout the dashboard.
$OwnerPlayer = "CrabisBad"

# These three always queue together, so they only ever appear on your own team -
# and Overwatch always lists your own team first, so that means the top five
# rows. Saying so lets the name matcher refuse to put a tracked player on the
# enemy side, which is worth having: a stranger's garbled name landing on one of
# your three quietly corrupts the only stats you actually care about, and it
# already happened once (an enemy called RUBEDO, read as "RIIBfDu", scored just
# high enough to be taken for Lisse).
#
# Set this to $false if you start tracking someone you play against.
$TrackedPlayersAlwaysAlly = $true

# ---------------------------------------------------------------------------
# Known misreads of the tracked names.
#
# These are exact OCR strings, and they win outright - no fuzzy scoring, no
# threshold. That matters because fuzzy matching has run out of room for these
# two names: measured over 221 real matches, the nearest *genuine stranger* on
# the ally side scores 0.707 against "Bennern" (SRNNIRW, CNMNSRN) while the
# match threshold is 0.72. There is 0.013 of headroom, so loosening the
# threshold to catch another Bennern variant would immediately start turning
# strangers into Bennern. Listing the variants explicitly is the only safe way.
#
# Add to these whenever the dashboard shows one of the three under a garbled
# name: put the garbled spelling here and it is fixed permanently, for past
# captures too (re-run Scan-Screenshots.ps1 -All).
#
# Write them as they appear after cleanup - capitals only, letters and digits
# only, with "/" read as I. Case does not matter.
# ---------------------------------------------------------------------------
$TrackedPlayerAliases = @{
    "Lisse" = @(
        "1ISSF", "1ISSE", "LISSF", "IISSF", "IISSE", "L1SSF", "L1SSE",
        "1LSSF", "LLSSF", "IISSI", "1ISSI", "LISSI"
    )
    "Bennern" = @(
        "BFNNFRN", "BENNFRN", "BFNNERN", "JENNERN", "JFNNFRN",
        "BFNNFRLY", "BFIWFRIY", "BFIWFRN", "BENNERLY", "BFNNFRIY",
        "8FNNFRN", "BFNNFRM", "BENNFRM"
    )
    "CrabisBad" = @(
        "CRABISBAD", "CRABISBRD", "CRRBISBRD", "CRABIS8AD", "CRRBISBAD",
        "TRRBLSBRD", "CRABLSBAD"
    )
}

# Canonical map names. The capture reader snaps OCR text to this list only
# when it is a close match; otherwise it preserves the OCR text for review.
# Keep this list in step with dashboard/src/heroData.js.
$CanonicalMaps = @(
    "Dorado", "Eichenwalde", "Hollywood", "Ilios", "King's Row",
    "Lijiang Tower", "Nepal", "Numbani", "Route 66", "Watchpoint: Gibraltar",
    "Junkertown", "Oasis", "Blizzard World", "Busan", "Rialto", "Havana",
    "Circuit Royal", "Colosseo", "Esperanca", "Midtown", "New Queen Street",
    "Paraiso", "Shambali Monastery", "Antarctic Peninsula", "New Junk City",
    "Samoa", "Suravasa", "Runasapi", "Aatlis", "Neon Junction", "Hanaoka",
    "Throne of Anubis", "Grimsvotn"
)

# ---------------------------------------------------------------------------
# Hero roles. Kept in step with the same table in dashboard/src/heroData.js; the
# capture side needs it to narrow portrait matching by the role glyph it read
# off the row, and the dashboard needs it to group the hero browser.
# ---------------------------------------------------------------------------
$HeroRoles = [ordered]@{
    Tank = @(
        "D.Mon", "D.Va", "Domina", "Doomfist", "Hazard", "Junker Queen", "Mauga",
        "Orisa", "Ramattra", "Reinhardt", "Roadhog", "Sigma", "Winston",
        "Wrecking Ball", "Zarya"
    )
    DPS = @(
        "Anran", "Ashe", "Bastion", "Cassidy", "Echo", "Emre", "Freja", "Genji",
        "Hanzo", "Hudson", "Junkrat", "Mei", "Pharah", "Reaper", "Shion", "Sierra",
        "Sojourn", "Soldier: 76", "Sombra", "Symmetra", "Torbjörn", "Tracer",
        "Vendetta", "Venture", "Widowmaker"
    )
    Support = @(
        "Ana", "Baptiste", "Brigitte", "Illari", "Jetpack Cat", "Juno", "Kiriko",
        "Lifeweaver", "Lúcio", "Mercy", "Mizuki", "Moira", "Wuyang", "Zenyatta"
    )
}

# Doctrine is Support. Keeping this outside the literal avoids any dependence
# on the legacy file's non-ASCII hero names.
$HeroRoles.Support += "Doctrine"
