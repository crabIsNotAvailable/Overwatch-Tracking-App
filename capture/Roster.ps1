# Roster.ps1
#
# Turns a garbled OCR read of a player name back into the real name.
#
# Windows' OCR engine is not good at Overwatch's italic condensed capitals.
# It is, however, *consistently* bad in the same ways: E reads as F, I reads
# as a slash, A reads as a sharp-s, G reads as a 6, and so on. So instead of a
# plain edit distance we use one where those specific swaps are nearly free -
# under it "CRssB/SBssD" scores 0.90 against "CrabisBad" while scoring near
# zero against every other name.
#
# The second half of the trick is that you keep seeing the same people. Once a
# name is in the roster (either because you listed it as tracked, or because
# you confirmed it in the dashboard) every future garbled read of it snaps
# back. Each raw string that snaps is remembered as an alias, so a read that
# was hard the first time is instant afterwards.

# Characters within any one of these groups are routinely confused for each
# other by OCR in this font, so swapping between them is cheap. Derived from
# the actual misreads observed on real captures rather than guessed.
$script:ConfusionSets = @(
    'IL1/\|!J',
    'EF',
    'O0QD',
    'CG6(<{O0Q9',
    'ARß4ÅÄ@',
    'S5$',
    'B8',
    'MWNU',
    'T7+',
    'YVW',
    'KX(',
    'Z2'
)

$script:ConfusionLookup = @{}
foreach ($set in $script:ConfusionSets) {
    foreach ($ch in $set.ToCharArray()) {
        if (-not $script:ConfusionLookup.ContainsKey($ch)) { $script:ConfusionLookup[$ch] = New-Object System.Collections.Generic.HashSet[char] }
        foreach ($other in $set.ToCharArray()) { [void]$script:ConfusionLookup[$ch].Add($other) }
    }
}

$script:SubstitutionCost = 0.25

# Cost of swapping two characters that are not in a shared confusion group.
# Still well below 1.0, because we are comparing a mangled read of a name
# against the name itself: the two are nearly always the same length, so a
# mismatch is overwhelmingly a substitution rather than a dropped or invented
# character, and pricing it like an insertion buries real matches.
$script:GenericSubstitutionCost = 0.6

function Get-ConfusionDistance {
    <#
      .SYNOPSIS
      Levenshtein distance where visually-confusable substitutions are nearly
      free and any substitution is cheaper than an insertion or deletion.
    #>
    param([string]$A, [string]$B)

    $a = $A.ToUpperInvariant().ToCharArray()
    $b = $B.ToUpperInvariant().ToCharArray()
    $n = $a.Length; $m = $b.Length
    if ($n -eq 0) { return [double]$m }
    if ($m -eq 0) { return [double]$n }

    $prev = New-Object 'double[]' ($m + 1)
    $cur = New-Object 'double[]' ($m + 1)
    for ($j = 0; $j -le $m; $j++) { $prev[$j] = $j }

    for ($i = 1; $i -le $n; $i++) {
        $cur[0] = $i
        for ($j = 1; $j -le $m; $j++) {
            $ca = $a[$i - 1]; $cb = $b[$j - 1]
            if ($ca -eq $cb) { $cost = 0.0 }
            elseif ($script:ConfusionLookup.ContainsKey($ca) -and $script:ConfusionLookup[$ca].Contains($cb)) { $cost = $script:SubstitutionCost }
            else { $cost = $script:GenericSubstitutionCost }

            $del = $prev[$j] + 1.0
            $ins = $cur[$j - 1] + 1.0
            $sub = $prev[$j - 1] + $cost
            $cur[$j] = [Math]::Min([Math]::Min($del, $ins), $sub)
        }
        $tmp = $prev; $prev = $cur; $cur = $tmp
    }
    $prev[$m]
}

function Get-NameSimilarity {
    param([string]$A, [string]$B)
    if (-not $A -or -not $B) { return 0.0 }
    $longest = [Math]::Max($A.Length, $B.Length)
    if ($longest -eq 0) { return 0.0 }
    1.0 - (Get-ConfusionDistance -A $A -B $B) / $longest
}

# ---------------------------------------------------------------------------
# Roster storage
# ---------------------------------------------------------------------------

function Import-Roster {
    <#
      .PARAMETER TrackedAliases
      Hashtable of tracked name -> known OCR misreads, from
      $TrackedPlayerAliases in config.ps1. Seeded on every load, so the
      declared list is the source of truth and can't be lost to roster churn.
    #>
    param([string]$Path, [string[]]$TrackedPlayers, [hashtable]$TrackedAliases)

    $players = @{}
    if (Test-Path $Path) {
        $raw = Get-Content $Path -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($p in @($raw.Players)) {
            if (-not $p.Name) { continue }

            $confirmed = [bool]$p.Confirmed
            $tracked = [bool]$p.Tracked
            # An unconfirmed name is just a raw OCR read, and the scoreboard
            # only ever renders names in capitals - so fold it, which also
            # merges entries left behind by earlier reads that differed on case
            # alone. Names you confirmed, and the tracked ones, keep the
            # spelling you gave them.
            $name = if ($confirmed -or $tracked) { [string]$p.Name }
                    elseif (Get-Command ConvertTo-BattleTag -ErrorAction SilentlyContinue) {
                        # Same normalisation new reads get, so an entry written
                        # by an older version doesn't shadow the current form.
                        ConvertTo-BattleTag ([string]$p.Name)
                    }
                    else { ([string]$p.Name).ToUpperInvariant() }
            if (-not $name) { continue }

            if ($players.ContainsKey($name)) {
                $existing = $players[$name]
                $existing.Sightings += [int]$p.Sightings
                foreach ($a in @($p.Aliases)) {
                    if ($a -and -not ($existing.Aliases -contains $a)) { [void]$existing.Aliases.Add($a) }
                }
                continue
            }

            $players[$name] = [PSCustomObject]@{
                Name      = $name
                Confirmed = $confirmed
                Tracked   = $tracked
                Sightings = [int]$p.Sightings
                Aliases   = [System.Collections.ArrayList]@(@($p.Aliases) | Where-Object { $_ })
            }
        }
    }

    # Clear out leftovers from a change to $TrackedPlayers. An entry still
    # flagged as tracked but no longer in the list, and never actually seen, is
    # the old spelling of a renamed player - drop it, because a stale tracked
    # flag would keep granting it the loose match threshold and the
    # always-on-your-team rule.
    foreach ($key in @($players.Keys)) {
        $entry = $players[$key]
        if (-not $entry.Tracked -or $TrackedPlayers -contains $entry.Name) { continue }
        if ($entry.Sightings -eq 0) { $players.Remove($key) } else { $entry.Tracked = $false }
    }

    # The tracked players always exist and always count as confirmed, so they
    # match from the very first capture with no dashboard work needed.
    foreach ($name in $TrackedPlayers) {
        if ($players.ContainsKey($name)) {
            $players[$name].Tracked = $true
            $players[$name].Confirmed = $true
        }
        else {
            $players[$name] = [PSCustomObject]@{
                Name = $name; Confirmed = $true; Tracked = $true
                Sightings = 0; Aliases = [System.Collections.ArrayList]@()
            }
        }
    }

    # Seed the misreads declared in config, so they are guaranteed present
    # however the roster file has drifted.
    if ($TrackedAliases) {
        foreach ($name in $TrackedAliases.Keys) {
            if (-not $players.ContainsKey($name)) { continue }
            $entry = $players[$name]
            foreach ($alias in @($TrackedAliases[$name])) {
                if (-not $alias) { continue }
                $clean = ConvertTo-AliasKey $alias
                if ($clean.Length -lt 3 -or $clean -eq (ConvertTo-AliasKey $name)) { continue }
                if (-not ($entry.Aliases -contains $clean)) { [void]$entry.Aliases.Add($clean) }
            }
        }
    }

    Repair-RosterIdentities -Players $players
    $players
}

function ConvertTo-AliasKey {
    # Aliases are compared against cleaned-up OCR output, so they have to be
    # stored in that same form.
    param([string]$Text)
    if (Get-Command ConvertTo-BattleTag -ErrorAction SilentlyContinue) { return (ConvertTo-BattleTag $Text) }
    ($Text -replace '[^\p{L}\p{N}]', '').ToUpperInvariant()
}

function Get-EntryStanding {
    # Tracked beats hand-confirmed beats an automatic read. Used to settle
    # which entry owns a contested alias.
    param($Entry)
    if ($Entry.Tracked) { return 3 }
    if ($Entry.Confirmed) { return 2 }
    1
}

function Repair-RosterIdentities {
    <#
      .SYNOPSIS
      Makes the roster internally consistent: one owner per alias, and no
      entry that is really another entry's misread.

      .DESCRIPTION
      Two things went wrong in practice and both silently broke matching.

      An alias is an identity claim - "this exact OCR string is this person" -
      so two entries claiming the same one is a contradiction. It is also
      actively harmful: both score the maximum, the resolver sees a tie it
      can't separate, and gives up. A mistyped correction ("asfd") holding
      LISSE's "LISSF" alias was enough to drop her recognition to 38%.

      And a garbled read that got promoted to its own entry competes with the
      player it is a misread of - "IISSF" sat in the roster beside LISSE while
      also being listed as her alias. Those get absorbed into the owner.
    #>
    param([hashtable]$Players)

    # --- one owner per alias -------------------------------------------------
    $claims = @{}
    foreach ($entry in $Players.Values) {
        foreach ($alias in @($entry.Aliases)) {
            if (-not $alias) { continue }
            $key = $alias.ToUpperInvariant()
            if (-not $claims.ContainsKey($key)) { $claims[$key] = @() }
            $claims[$key] += $entry
        }
    }

    foreach ($key in @($claims.Keys)) {
        $owners = @($claims[$key])
        if ($owners.Count -lt 2) { continue }
        $winner = @($owners | Sort-Object `
            @{ E = { Get-EntryStanding $_ }; Descending = $true }, `
            @{ E = { $_.Sightings }; Descending = $true }, Name)[0]
        foreach ($loser in $owners) {
            if ($loser -eq $winner) { continue }
            $drop = @($loser.Aliases | Where-Object { $_.ToUpperInvariant() -eq $key })
            foreach ($a in $drop) { $loser.Aliases.Remove($a) }
        }
    }

    # --- an alias must not be another player's actual name -------------------
    # "CRABISBAD" had ended up as an alias of a stray entry called "asd", which
    # would have outscored CrabisBad himself on a clean read (an alias beats any
    # similarity score). Only the length filter happened to be hiding it.
    foreach ($entry in $Players.Values) {
        foreach ($alias in @($entry.Aliases)) {
            if (-not $alias) { continue }
            $named = $Players.Values | Where-Object {
                $_ -ne $entry -and $_.Name.ToUpperInvariant() -eq $alias.ToUpperInvariant()
            } | Select-Object -First 1
            if (-not $named) {
                # Also catch the case where the alias is the *cleaned* form of a
                # tracked name, e.g. "CRABISBAD" against "CrabisBad".
                $named = $Players.Values | Where-Object {
                    $_ -ne $entry -and (ConvertTo-AliasKey $_.Name) -eq $alias.ToUpperInvariant()
                } | Select-Object -First 1
            }
            if ($named -and (Get-EntryStanding $named) -ge (Get-EntryStanding $entry)) {
                $entry.Aliases.Remove($alias)
            }
        }
    }

    # --- absorb entries that are really someone else's misread ---------------
    # Rebuilt after the pass above so only surviving claims count.
    $aliasOwner = @{}
    foreach ($entry in $Players.Values) {
        foreach ($alias in @($entry.Aliases)) {
            if ($alias) { $aliasOwner[$alias.ToUpperInvariant()] = $entry }
        }
    }

    foreach ($key in @($Players.Keys)) {
        $entry = $Players[$key]
        if ($entry.Tracked) { continue }
        $owner = $aliasOwner[$entry.Name.ToUpperInvariant()]
        if (-not $owner -or $owner -eq $entry) { continue }
        # Never fold a name the user confirmed into something else.
        if ($entry.Confirmed -and -not $owner.Tracked) { continue }

        $owner.Sightings += $entry.Sightings
        foreach ($a in @($entry.Aliases)) {
            if ($a -and -not ($owner.Aliases -contains $a)) { [void]$owner.Aliases.Add($a) }
        }
        $Players.Remove($key)
    }

    # --- drop the debris of a mistyped correction ---------------------------
    # Confirmed by hand, never actually seen, and no aliases left once the
    # contested ones went back to their real owner: nothing but a stray match
    # target.
    foreach ($key in @($Players.Keys)) {
        $entry = $Players[$key]
        if ($entry.Tracked -or -not $entry.Confirmed) { continue }
        if ($entry.Sightings -eq 0 -and @($entry.Aliases).Count -eq 0) { $Players.Remove($key) }
    }
}

function Export-Roster {
    param([hashtable]$Roster, [string]$Path)
    $ordered = $Roster.Values | Sort-Object @{ E = { $_.Tracked }; Descending = $true }, @{ E = { $_.Sightings }; Descending = $true }, Name
    $payload = [PSCustomObject]@{
        Comment = "Player names the tracker has learned. Edit 'Name' to correct a misread and set Confirmed to true - every future capture that OCRs to something similar will then snap to it."
        Players = @($ordered)
    }
    $payload | ConvertTo-Json -Depth 5 | Set-Content -Path $Path -Encoding UTF8
}

# ---------------------------------------------------------------------------
# Matching
# ---------------------------------------------------------------------------

# A tracked player is matched loosely (you see them every game, and a false
# match against one of the other nine strangers is unlikely and easy to spot).
# An auto-added, never-confirmed name needs a much closer read before another
# read is folded into it, otherwise garbage accretes onto garbage.
$script:Thresholds = @{ Tracked = 0.72; Confirmed = 0.72; Unconfirmed = 0.82 }
# If the runner-up scores about as well as the winner we cannot tell them
# apart, so keep the raw read rather than guess.
$script:AmbiguityMargin = 0.05

function Resolve-ScoreboardNames {
    <#
      .SYNOPSIS
      Resolves all ten rows of a scoreboard at once.

      .DESCRIPTION
      Resolving rows one at a time throws away a constraint worth having: the
      ten players in a match are ten *different* people, so no two rows can be
      the same person. Scoring every row against every known name and then
      assigning best-match-first, never reusing a name, stops one confident
      read from being duplicated onto a second, blurrier row that happened to
      look a bit like it.

      .PARAMETER CandidatesPerRow
      Array of ten string arrays - the raw OCR readings for each row.

      .PARAMETER Teams
      "Ally" or "Enemy" per row. Combined with -TrackedAlwaysAlly this stops a
      tracked player being matched to an enemy row.

      .PARAMETER TrackedAlwaysAlly
      Set when the tracked players only ever play on your own team. Cheap and
      effective: it removes half the scoreboard from consideration for exactly
      the names where a false match does the most damage.
    #>
    param(
        [System.Collections.Generic.List[string[]]]$CandidatesPerRow,
        [hashtable]$Roster,
        [string[]]$Teams,
        [bool]$TrackedAlwaysAlly = $false
    )

    # Score every (row, known name) pair once.
    $rows = @()
    for ($i = 0; $i -lt $CandidatesPerRow.Count; $i++) {
        $rows += [PSCustomObject]@{
            Index   = $i
            Cleaned = @(Get-CleanedCandidates -Candidates $CandidatesPerRow[$i])
            Result  = $null
        }
    }

    $pairs = @()
    foreach ($row in $rows) {
        $isEnemy = $TrackedAlwaysAlly -and $Teams -and $Teams[$row.Index] -eq 'Enemy'
        foreach ($c in $row.Cleaned) {
            foreach ($entry in $Roster.Values) {
                # A tracked player can't be on the other team, so don't let a
                # stranger's garbled name be mistaken for one of them.
                if ($isEnemy -and $entry.Tracked) { continue }
                if ([Math]::Abs($entry.Name.Length - $c.Clean.Length) -gt 3) { continue }

                # An alias seen before is an already-verified answer, so score
                # it above anything the distance metric can produce.
                if ($entry.Aliases -contains $c.Clean) {
                    $pairs += [PSCustomObject]@{
                        Row = $row.Index; Name = $entry.Name; Score = 2.0
                        Standing = (Get-EntryStanding $entry); Clean = $c.Clean
                    }
                    continue
                }

                $threshold = if ($entry.Tracked) { $script:Thresholds.Tracked }
                             elseif ($entry.Confirmed) { $script:Thresholds.Confirmed }
                             else { $script:Thresholds.Unconfirmed }
                $sim = Get-NameSimilarity -A $c.Clean -B $entry.Name
                if ($sim -ge $threshold) {
                    $pairs += [PSCustomObject]@{
                        Row = $row.Index; Name = $entry.Name; Score = $sim
                        Standing = (Get-EntryStanding $entry); Clean = $c.Clean
                    }
                }
            }
        }
    }

    # Assign greedily from the most confident pair down, never reusing a row
    # or a name.
    $takenRows = @{}; $takenNames = @{}
    # Standing breaks ties before the ambiguity guard sees them: a tracked
    # player outranks a hand-confirmed name, which outranks a name the reader
    # invented on its own. Without this, a stray entry holding one of their
    # aliases scores the same 2.0 and the guard throws both away.
    $ranked = @($pairs | Sort-Object @{ E = 'Score'; Descending = $true }, @{ E = 'Standing'; Descending = $true })
    for ($k = 0; $k -lt $ranked.Count; $k++) {
        $p = $ranked[$k]
        if ($takenRows.ContainsKey($p.Row) -or $takenNames.ContainsKey($p.Name)) { continue }

        # Refuse to guess when a different name for this same row scored
        # almost as well *and* has equal claim to it.
        $rival = $ranked | Where-Object {
            $_.Row -eq $p.Row -and $_.Name -ne $p.Name -and -not $takenNames.ContainsKey($_.Name) -and
            $_.Standing -ge $p.Standing
        } | Select-Object -First 1
        if ($rival -and ($p.Score - $rival.Score) -le $script:AmbiguityMargin) { continue }

        $takenRows[$p.Row] = $true
        $takenNames[$p.Name] = $true
        $rows[$p.Row].Result = [PSCustomObject]@{
            Name = $p.Name; Confidence = "High"; Matched = $true; Raw = $p.Clean
        }
    }

    # Anything left unassigned falls back to the best raw read.
    foreach ($row in $rows) {
        if (-not $row.Result) { $row.Result = Select-RawName -Cleaned $row.Cleaned }
    }
    , @($rows | ForEach-Object { $_.Result })
}

function Get-CleanedCandidates {
    param([string[]]$Candidates)
    $cleaned = @()
    foreach ($raw in $Candidates) {
        $clean = ConvertTo-BattleTag $raw
        if ($clean.Length -lt 3) { continue }
        $cleaned += [PSCustomObject]@{ Raw = $raw; Clean = $clean }
    }
    $cleaned
}

function Select-RawName {
    <#
      .SYNOPSIS
      Picks the best of several garbled readings when none matched a known
      name. Prefers a spelling more than one preprocessing variant produced -
      independent agreement is the only quality signal available here.
    #>
    param([array]$Cleaned)

    if (-not $Cleaned -or $Cleaned.Count -eq 0) {
        return [PSCustomObject]@{ Name = ""; Confidence = "None"; Matched = $false; Raw = "" }
    }
    $votes = $Cleaned | Group-Object Clean | Sort-Object `
        @{ E = { $_.Count }; Descending = $true }, `
        @{ E = { Get-NameCleanliness $_.Name }; Descending = $true }, `
        @{ E = { $_.Name.Length }; Descending = $true }
    $best = $votes[0]
    [PSCustomObject]@{
        Name       = $best.Name
        Confidence = $(if ($best.Count -ge 2) { "Medium" } else { "Low" })
        Matched    = $false
        Raw        = $best.Group[0].Raw
    }
}

function Resolve-PlayerName {
    <#
      .SYNOPSIS
      Picks the best real name for one player row, given every string OCR
      produced for it.

      .OUTPUTS
      Name       - the name to record
      Confidence - High (snapped to a known player), Medium (variants agreed),
                   or Low (single garbled read, likely needs correcting)
      Matched    - whether it snapped to an existing roster entry
      Raw        - the best raw OCR string, kept for debugging and as an alias
    #>
    param(
        [string[]]$Candidates,
        [hashtable]$Roster
    )

    $cleaned = @()
    foreach ($raw in $Candidates) {
        $clean = ConvertTo-BattleTag $raw
        if ($clean.Length -lt 3) { continue }
        $cleaned += [PSCustomObject]@{ Raw = $raw; Clean = $clean }
    }
    if ($cleaned.Count -eq 0) {
        return [PSCustomObject]@{ Name = ""; Confidence = "None"; Matched = $false; Raw = "" }
    }

    # An alias seen before is an exact, already-verified answer.
    foreach ($c in $cleaned) {
        foreach ($entry in $Roster.Values) {
            if ($entry.Aliases -contains $c.Clean) {
                return [PSCustomObject]@{ Name = $entry.Name; Confidence = "High"; Matched = $true; Raw = $c.Raw }
            }
        }
    }

    # Score every candidate against every known name and keep the two best
    # distinct names, so we can check the winner is a clear winner.
    $scored = @()
    foreach ($c in $cleaned) {
        foreach ($entry in $Roster.Values) {
            if ([Math]::Abs($entry.Name.Length - $c.Clean.Length) -gt 3) { continue }
            $threshold = if ($entry.Tracked) { $script:Thresholds.Tracked }
                         elseif ($entry.Confirmed) { $script:Thresholds.Confirmed }
                         else { $script:Thresholds.Unconfirmed }
            $sim = Get-NameSimilarity -A $c.Clean -B $entry.Name
            if ($sim -ge $threshold) {
                $scored += [PSCustomObject]@{ Name = $entry.Name; Similarity = $sim; Raw = $c.Raw; Clean = $c.Clean }
            }
        }
    }

    if ($scored.Count -gt 0) {
        $ranked = $scored | Sort-Object Similarity -Descending
        $winner = $ranked[0]
        $rival = $ranked | Where-Object { $_.Name -ne $winner.Name } | Select-Object -First 1
        if (-not $rival -or ($winner.Similarity - $rival.Similarity) -gt $script:AmbiguityMargin) {
            return [PSCustomObject]@{ Name = $winner.Name; Confidence = "High"; Matched = $true; Raw = $winner.Clean }
        }
    }

    # Nothing known matched: fall back to the raw read. Prefer a spelling that
    # more than one preprocessing variant produced - independent agreement is
    # the only quality signal available here.
    $votes = $cleaned | Group-Object Clean | Sort-Object `
        @{ E = { $_.Count }; Descending = $true }, `
        @{ E = { Get-NameCleanliness $_.Name }; Descending = $true }, `
        @{ E = { $_.Name.Length }; Descending = $true }
    $best = $votes[0]
    $confidence = if ($best.Count -ge 2) { "Medium" } else { "Low" }

    [PSCustomObject]@{ Name = $best.Name; Confidence = $confidence; Matched = $false; Raw = $best.Group[0].Raw }
}

function Get-NameCleanliness {
    # Rough plausibility score for a BattleTag: real names are mostly letters
    # and don't mix scripts. Used only to break ties between competing reads.
    param([string]$Name)
    if (-not $Name) { return 0.0 }
    $letters = ([regex]::Matches($Name, '\p{L}')).Count
    $score = $letters / [double]$Name.Length
    if ($Name -match '^\p{L}') { $score += 0.2 }   # BattleTags start with a letter
    if ($Name -match '\d{3,}') { $score -= 0.3 }   # long digit runs are misreads
    $score
}

function Add-ConfirmedName {
    <#
      .SYNOPSIS
      Records a name the user has corrected by hand as confirmed, remembering
      the OCR text it replaced as an alias.

      .DESCRIPTION
      This is what makes correcting a name a one-time job: the alias is an
      exact key, so the identical misread is recognised instantly next time,
      and the confirmed flag also loosens the fuzzy threshold for readings
      that are merely close.
    #>
    param([hashtable]$Roster, [string]$Name, [string]$Alias)

    if (-not $Name) { return }
    if (-not $Roster.ContainsKey($Name)) {
        $Roster[$Name] = [PSCustomObject]@{
            Name = $Name; Confirmed = $true; Tracked = $false
            Sightings = 0; Aliases = [System.Collections.ArrayList]@()
        }
    }
    $entry = $Roster[$Name]
    $entry.Confirmed = $true
    if (-not ($Alias -and $Alias.Length -ge 3 -and $Alias -ne $Name)) { return }

    # An alias identifies one person, so take it off anyone else who was
    # claiming it - otherwise both score the maximum and the resolver, unable
    # to separate them, discards the match altogether.
    foreach ($other in $Roster.Values) {
        if ($other -eq $entry) { continue }
        $held = @($other.Aliases | Where-Object { $_.ToUpperInvariant() -eq $Alias.ToUpperInvariant() })
        foreach ($a in $held) { $other.Aliases.Remove($a) }
    }
    if (-not ($entry.Aliases -contains $Alias)) { [void]$entry.Aliases.Add($Alias) }
}

function Add-RosterSighting {
    <#
      .SYNOPSIS
      Records that a name was seen, adding it to the roster if new and
      remembering the raw read as an alias so it matches instantly next time.
    #>
    param([hashtable]$Roster, [string]$Name, [string]$RawAlias, [bool]$Matched)

    if (-not $Name) { return }
    if (-not $Roster.ContainsKey($Name)) {
        $Roster[$Name] = [PSCustomObject]@{
            Name = $Name; Confirmed = $false; Tracked = $false
            Sightings = 0; Aliases = [System.Collections.ArrayList]@()
        }
    }
    $entry = $Roster[$Name]
    $entry.Sightings++
    # Only remember aliases for names we are confident about; caching an alias
    # onto an unconfirmed garbled name would just entrench the garble.
    if ($Matched -and $RawAlias -and $RawAlias -ne $Name -and -not ($entry.Aliases -contains $RawAlias)) {
        [void]$entry.Aliases.Add($RawAlias)
    }
}
