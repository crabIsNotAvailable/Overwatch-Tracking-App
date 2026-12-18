# Overwatch Match Tracker

Press Overwatch's own screenshot key on the post-match scoreboard and this reads every player's name, hero, role, elims, assists, deaths, damage, healing, damage mitigated, the map, the match length and who won — straight off the image, no typing — then logs it so you can browse your trends in a local dashboard.

Runs entirely on your PC. The capture side needs nothing beyond what Windows already ships with; the dashboard is a small Vite app and needs Node (installed at `C:\Program Files\nodejs`).

It watches the folder Overwatch saves screenshots to (`C:\Users\Martin\Documents\Overwatch\ScreenShots\Overwatch` by default) and processes each new file as it appears, so the only hotkey involved is whatever you already have bound to Overwatch's screenshot key (Settings > Controls > Miscellaneous > Screenshot).

## Command reference

Run everything from the project root. PowerShell blocks unsigned scripts by default, hence the `-ExecutionPolicy Bypass` on each line.

```powershell
cd "C:\Users\Martin\Documents\ow-tracking-app\ow-tracking-app"
```

**Everyday**

```powershell
# Start the tracker and leave it open while you play. It first pulls any edits
# made on the website, catches up on anything missed since last time, then logs
# each new screenshot as you take it and uploads it to the database.
powershell -ExecutionPolicy Bypass -File "capture\Track-Match.ps1"

# Open the dashboard and sign in with Google. First time only: npm install.
cd dashboard
npm run dev          # http://localhost:5173, reloads as files change
```

Edits on the website save to the database straight away — there is no corrections file or apply step any more. See *The database* below.

Other dashboard commands, also from `dashboard\`: `npm run build` writes the site to `dashboard\dist\`, and `npm run preview` serves that build at http://localhost:4173. Screenshots stay in `screenshots\` and are served to both by a small middleware in `vite.config.js`; they are not copied into the build. A terminal opened before Node was installed won't find `npm` until it is reopened. If PowerShell says *npm.ps1 cannot be loaded because running scripts is disabled*, type `npm.cmd` instead of `npm` (e.g. `npm.cmd run dev`), or allow local scripts once with `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`.

**Catching up and correcting**

```powershell
# Read any matches captured while the tracker wasn't running.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1"

# Re-read every screenshot with the corrected names now in the roster. Safe:
# anything you set on the website is kept.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1" -All

# Move matches between the local log and the database by hand. The scripts
# above already do this; these are for when you want it without a scan.
& "C:\Program Files\nodejs\node.exe" capture\firebase\sync.mjs pull
& "C:\Program Files\nodejs\node.exe" capture\firebase\sync.mjs push --all
```

**Occasional**

```powershell
# See what a scan would pick up, without changing anything.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1" -WhatIf

# Pull in screenshots from somewhere else.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1" -Path "D:\old-screenshots"

# Rebuild the match log from scratch.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1" -Fresh -All

# Re-read only the stats, only the heroes, or only the match lengths, leaving
# everything else (including names you corrected by hand) exactly as it is.
powershell -ExecutionPolicy Bypass -File "capture\Repair-Stats.ps1"
powershell -ExecutionPolicy Bypass -File "capture\Repair-Heroes.ps1"
powershell -ExecutionPolicy Bypass -File "capture\Repair-Durations.ps1"

# Rebuild the digit templates the stat reader uses. Only needed if Overwatch
# changes its scoreboard font.
powershell -ExecutionPolicy Bypass -File "capture\Build-DigitTemplates.ps1"

# Refresh the dashboard's hero portraits (scanning and repairing do this for you).
powershell -ExecutionPolicy Bypass -File "capture\Import-Portraits.ps1"

# Check the reader still works after changing anything in capture.
powershell -ExecutionPolicy Bypass -File "capture\Test-Accuracy.ps1"
```

Full flag lists are in the sections below, and every script explains itself in the comment block at the top of the file.

## Who it's for

The dashboard is built around three tracked players — **CrabisBad**, **Lisse** and **Bennern** — set in `$TrackedPlayers` in `capture/config.ps1`. Everyone else in a match is still recorded, but they live in their own tab, because averaging your damage together with nine strangers' produces a number that means nothing.

Tracked players also get special treatment from the name matcher. You appear in every game, so a garbled read only has to be roughly right to snap back. And because the three of you queue together — and Overwatch always lists your own team first — a tracked name is only ever matched against your team's rows (`$TrackedPlayersAlwaysAlly` in `config.ps1`). Without that, an enemy called RUBEDO, read as `RIIBfDü`, was briefly taken for Lisse.

### Keeping the three names consistent

Fuzzy matching has run out of room for these names, and the numbers say so. Measured over 221 real matches, the closest *genuine stranger* on the ally side scores **0.707** against "Bennern" (`SRNNIRW`, `CNMNSRN`) while the match threshold is **0.72**. There is 0.013 of headroom — loosening the threshold enough to catch one more Bennern variant would immediately start turning strangers into Bennern.

So the variants are listed explicitly instead, in **`$TrackedPlayerAliases`** in `config.ps1`. Those are exact strings and they win outright, no scoring involved:

```powershell
$TrackedPlayerAliases = @{
    "Lisse"   = @("1ISSF", "LISSF", "IISSF", ...)
    "Bennern" = @("BFNNFRN", "JENNERN", "BENNFRN", ...)
}
```

If the dashboard ever shows one of the three under a garbled name, add that spelling to the list and it is fixed permanently — including for past captures, after a `Scan-Screenshots.ps1 -All`. Write them the way the reader leaves them: capitals only, letters and digits only, `/` read as I. The list is re-seeded on every load, so it can't be lost to roster churn.

**An alias belongs to exactly one player.** The roster used to allow two entries to claim the same one, and that silently broke matching: both score the maximum, the resolver can't separate them, and it discards the match entirely. A single mistyped correction (`asfd`, holding Lisse's `LISSF`) was enough to drop her recognition to 38%. The roster is now checked and repaired on every load — contested aliases go to the tracked or hand-confirmed owner, an entry that is really another player's misread is absorbed into them, and an alias that is actually someone else's name is dropped.

## First-time setup

**1. Make sure Overwatch has a screenshot key bound** — Settings > Controls > Miscellaneous > Screenshot.

**2. Check the screenshots path.** `$OverwatchScreenshotsDir` in `capture/config.ps1`.

**3. Run the tracker.** Double-click **`Start Tracker.cmd`** in the repo folder. Once, run `capture\Make-Shortcut.ps1` to put an *Overwatch Tracker* shortcut on the desktop and in the Start menu (right-click it > Pin to taskbar for one-click starts). Under the hood it is just:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Track-Match.ps1"
```

Leave that window open while you play. It prints `Overwatch match tracker running.` when ready, and puts the tracker's icon in the notification area (bottom right): hover it for the last match, get a notification when a match is saved, and right-click to hide/show the window, open the dashboard (set `$DashboardUrl` in `capture/config.ps1`) or stop the tracker. Idle cost is a couple of MB and no CPU.

**4. Capture a match.** With the post-match scoreboard on screen, press your screenshot key. Within a couple of seconds you'll see the map, the outcome and your own line printed back:

```
[OK] ScreenShot_26-08-21_15-00-03-000.jpg
     map: PUSH | NEW QUEEN STREET  outcome: AllyWin  length: 4:09
     CrabisBad on Emre: 14/0/2, 4714 dmg
```

**Take the screenshot while the VICTORY / DEFEAT banner is still showing** behind the table — it is the only thing on the scoreboard that says who won. Without it the match logs as Unknown and you set it on the website; see *How the outcome is worked out* below. The scoreboard is located in each screenshot from its own edges, so there is nothing to calibrate.

**5. Open the dashboard** — from `dashboard\`, `npm run dev`, then sign in with Google. New matches appear on a refresh.

## The dashboard

Two themes, switched with the round sun/moon button at the top right: **light** after My Melody (soft baby-pink page, near-white cards, a rose accent) and **dark** after Kuromi (black page, violet cards, her pink skull as the accent). It follows your system setting until you pick one, then remembers the choice. Every colour lives in `dashboard/src/tokens.css`, and the charts read theirs from the same place through `src/chartTheme.js`, so the two can't drift apart. All text meets WCAG AA contrast in both, and the three chart series stay distinguishable for colour-blind readers. Each stat keeps its colour everywhere: elims and damage in the first series colour, assists and healing in the second, deaths in the third.

It is about **one account at a time**, picked with the round button at the top left (CrabisBad, Lisse or Bennern; drop a picture at `dashboard/public/avatars/<name>.png` and it replaces the initial). Two bars apply to **every tab**:

- **Top:** map type (Control, Payload, Hybrid, Push, Flashpoint), role (Tank, DPS, Support), and the unit stats are shown in.
- **Bottom:** Week, **Month** (the default), Year or All time — rolling windows ending today, so the last 7, 30 or 365 days. Charts plot each game over a week or a month, weekly averages over a year, and monthly averages over all time.

Everything you pick is remembered in the browser.

**Overview** — the headline tiles; a 2×2 cluster of charts (eliminations/assists/deaths, damage, healing, deaths) with dashed **trend lines** you can switch off; the account's heroes down the right with win rates; and their maps underneath. The arrow on the hero or map card opens that tab; clicking a hero or a map opens it with that one picked. Clicking a point in a chart opens that match.

**Heroes** — every hero played in the period, sortable by any column (click a header; again to flip; deaths sort fewest-first). Top 8, then *Show all*. The picked hero gets a panel with its form over time and **you vs everyone else who played that hero in your matches** — mostly strangers from the same lobbies, so it reads as "for this hero, at this level, am I above or below the others". Below: rankings of your heroes with 3+ games for most damage, eliminations, assists, healing, fewest deaths and best win rate.

**Maps** — win rate by map type, every map sortable the same way, a panel for the picked map (heroes you played there, your latest games on it), and your best maps per stat. Map types come from the mode text in your own screenshots' map banners; Grimsvotn's was checked by eye (Payload).

**Match History** — one row per match: map, type, how long ago, result, length; your hero and your elims / assists / deaths; your damage, healing and mitigation with per-10 rates; both teams. The chevron opens the full scoreboard under the row — every field editable — with the screenshot beneath when running locally. 30 rows at a time.

Each row carries **awards**. Against the lobby: **MVP**, most damage, healing, eliminations, assists, mitigation, fewest deaths (only for an outright leader). Personal milestones: **Unkillable** (under one death per five minutes) and Bronze / Silver / Gold / Diamond **damage** and **healing** at 8,000 / 10,000 / 13,000 / 15,000 per 10 minutes. MVP has to be fair across roles, which took two goes: measuring each stat against the best in the lobby gave tanks 41% of MVPs for 20% of players (a team has one tank, so mitigation is barely contested). Now every stat is judged against what's normal *for that role* across the whole log, each role weighs the stats that are its job, and a game is ranked by its percentile among all games in that role. Over 583 matches that gives tanks 21%, DPS 45% and supports 35% of MVPs, against 20 / 40 / 40% of players.

Match History rows also show the map's picture faded in behind the left side, and the game's **playstyle** tag (below).

**Profile** — what kind of player the account is, read off *all* its games: it ignores the period bar and the map/role/unit filters, and always works per 10 minutes.

- **Player card:** headline playstyle with the numbers behind it, a signature stat, role split and most-played heroes.
- **Playstyles:** every game's stats are ranked against every game played *in the same role* in your lobbies, which are mostly strangers. A game earns a playstyle when it fits a profile: Assassin (high elims, low deaths), Teamfighter, Berserker, Demolisher, Glass Cannon, Medic, Combat Medic, Juggernaut (mitigation), Guardian, Bulletproof (very low deaths) or Survivor. An account "has" a playstyle when it earns it clearly more often than other players in the same roles, ranked by how many extra games that is. Logic in `dashboard/src/playstyle.js`.
- **Traits** over many games: Coin Flip / Steady (wins vs losses gap compared with the lobby's), Flex / role Main, One-Trick / Swiss Army Knife, Grinder, Closer / Stomper, Momentum Player / Comeback Kid, Night Owl / Early Bird.
- **You vs the lobby:** your average per role next to the lobby's, and what share of games you beat.
- **Trends:** a month-by-month (or week-by-week) table, plus plain sentences on what's getting better, worse or holding steady over the last 30 days against the 30 before. A change only counts if it is at least 8% (5 points for win rate) *and* bigger than the game-to-game noise.
- **Maps and roles, By the numbers:** win rate per mode and role, best and worst maps and heroes (weighted for games played, so a hot streak on a rarely picked hero doesn't top the list), streaks, sessions, time of day, day of week, match length, wins vs losses, playing with the other tracked accounts, and single-game records.

The period bar at the bottom can also pick a specific week, month or year (the ^ on the active button). Map pictures (`dashboard/public/maps/`) are from owherostats.com; headings use the Big Noodle Titling Oblique font (`dashboard/public/fonts/`, freeware by Sentinel Type).

**Everyone seen** — in the account menu. Every player in the filtered matches with a box to fix a misread name everywhere; most strangers' names come through garbled, so it's a tool rather than a tab.

#### Per 10 minutes, per match, or per life

A per-match total says less than it looks like it does: matches run from 2:57 to 19:51, so averaging totals mostly measures how long your games happened to be. **Per 10 minutes is therefore the default.** *Per life* divides by deaths + 1 — you play one more life than you lose — and answers how much you get done before dying; a game spent trading yourself away shows a healthy per-10 and a poor per-life. Deaths stay a per-match count in that mode (deaths per life would be ≈1 for everybody), and headers always show the unit. Untimed matches are left out of per-10 figures rather than counted as zero.

**Healing** figures come from support games only — rows under 2,000 healing per 10 minutes are a damage hero's or tank's, and averaging their zeros in would mean nothing. Over the tracked players that split keeps 223 of 226 support games and drops 5 of 6 tank games. The test is always in per-10 terms, whatever the display unit.

### Correcting misreads, and why it's worth doing once

Overwatch's italic condensed font is hard on Windows' OCR. Numbers come out reliably; names often don't, especially for strangers you've only seen once.

So the dashboard flags what it wasn't sure about:

| Marker | Meaning |
|---|---|
| Amber box around a number | There was a value on screen here but it couldn't be read. Not a zero — an unknown. |
| Dashed box around a name | OCR wasn't confident. |
| Green box | Set by hand. |

Fix anything wrong and it's saved — the header shows *Saving…* then *Saved*, or what went wrong. Nothing else to do.

The part that compounds happens the next time the tracker starts (or any scan or repair runs): it pulls your edits down and learns from two kinds. A corrected **name** goes into `data/roster.json` as confirmed, with the OCR text it replaced as an alias, so every future capture of that player is recognised. A corrected **hero** has that portrait saved as an in-game sample, so that hero is matched on it from then on. Across the five sample captures, names go from 13/50 correct on a cold start to 42/50 once corrected — and 42/46 ignoring the Cyrillic names, which need a language pack.

### The database

The matches live in Firestore (Firebase project `ow-tracking-app`), so the dashboard can be used from anywhere and by more than one person, and an edit is saved the moment it's made. The old flow kept edits in the browser until they were downloaded and applied on the PC — and when the dashboard moved to a new address it lost 200 hand-set win/loss results that way (they were recovered from the old browser's storage).

- **Who can see and edit** is set in `firestore.rules`, pasted into the Firebase console under Firestore Database → Rules: anyone signed in with Google can read; only the email addresses listed in `isEditor()` can edit. Add an address there and publish to give someone edit access. Nobody can create or delete matches from the website.
- **The capture side** uploads with a service-account key at `secrets\firebase-service-account.json`, which is gitignored and must stay that way — it can write to the whole database. `capture\firebase\sync.mjs` does the moving: `pull` brings edits down into `data\matches.json` (keeping any match not yet uploaded), and `push` sends matches up, writing only the ones that changed. The free tier allows 20,000 writes a day, and a repair that pushes the whole log typically writes a handful.
- **Your edits are never overwritten.** Every edit sets a flag on the field — `OutcomeConfirmed`, `DurationConfirmed`, `MapConfirmed`, and per player `StatsConfirmed`, `HeroConfirmed`, `NameConfirmed` — and `push` keeps the database's value for every flagged field, while still taking new readings for everything else. Checked end to end with a test match: a re-read that put the OCR values back left the website's win and death count in place and took its new elims count.
- **Offline is fine.** A match that can't be uploaded stays in the local log, its id goes into `data\sync-pending.json`, and the next upload sends it.
- **An account that can read but not edit** finds out on its first edit: the change is put back, the header says *View only*, and the fields switch off.

### Getting heroes right

Portraits are matched against the art in `assets/heroes/`, which is framed differently from the scoreboard tile — more helmet and shoulders, less face. For most heroes that still works. For some it doesn't: **Juno scored 1.492 against Jetpack Cat's 1.490**, a literal cat winning by 0.002, so 31 of Lisse's Juno games were logged as Jetpack Cat. Jetpack Cat had become the 4th most common hero in the data.

The fix is per-hero rather than a global tweak: keep crops **from the game itself** as extra references. The same hero's tile then matches at a distance of about 0.002 instead of 1.49.

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Import-HeroSamples.ps1"
```

This labels itself. The post-match panel prints *your own* hero as text, so for your row the answer is known independently of the portrait — one reliable sample per capture, no manual work. It also gave the only trustworthy labels available in bulk, which is what made it possible to tune the matcher against real data instead of a handful of hand-picked rows.

Heroes only your teammates play can't be labelled that way. For those, correct the hero once in the dashboard: the next database pull keeps that crop as a sample, and every later capture of that hero matches on it. Then:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Repair-Heroes.ps1"
```

re-reads **only** the hero for every logged match, leaving names, stats, map, duration and outcome alone — which `Scan-Screenshots.ps1 -All` would not, since it re-derives names too. Rows whose hero you set by hand are skipped. `-WhatIf` reports what would change without writing.

Two things worth knowing about samples. They only count when the match is genuinely close (under 0.6): being screenshots themselves they share the scoreboard's lighting with *every* tile, so uncapped they gave heroes with samples an unfair edge — Emre's six absorbed ~80 rows of Bastion, Genji, Mei and Sombra. And all of a hero's references are collapsed to their best score before ranking, or two references for the same hero would look like rivals and cancel each other out.

Measured on 93 labelled rows held out of the sample set: **93 correct, 0 wrong, 0 unknown**.

`Repair-Heroes.ps1` finishes by listing the heroes your tracked players use that are **still matched on artwork alone**, biggest first. Those are the ones at risk, and one correction each removes them from the list. This is not a rare failure — three of them turned up in one sitting:

| Recorded as | Actually | Rows |
|---|---|---|
| Jetpack Cat | Juno | 72 |
| Baptiste | Ana | 101 |
| Emre | Reaper / Bastion | 11 |

Each had the same shape: the wrong hero's artwork beat the right hero's *own* artwork, often by a wide margin (Emre scored 1.21 on Reaper's tile against Reaper's 1.48). No distance or margin rule can catch that — the winner isn't marginal, it's confidently wrong. Only a sample fixes it.

### The match clock: read the colour, not the brightness

The HUD prints the time as `TIME:10:27`, and for a long while the tracker recorded no length at all on **122 of 221 matches** — 55%. Dumping the crops ruled out the obvious explanations: the crop rect was right, and every clock was crisply legible by eye, including on the captures that read nothing.

The cause is the label. `TIME:` is white and the digits are orange, so an upscale-and-threshold pass hands OCR one run of glyphs with a colon in the middle of it, and the engine declines to guess. Isolating orange throws the label away and leaves nothing but the number. Measured against twelve hand-read clocks:

| How it's read | Correct | Wrong | No read |
|---|---|---|---|
| Upscale ×4 (what it used to do) | 2 | 0 | 10 |
| Upscale ×6 | 6 | 0 | 6 |
| De-italicise, ×6 | 4 | 0 | 8 |
| **Orange only, ×6** | **12** | 0 | **0** |
| Orange only, ×8 | 12 | 0 | 0 |

`Read-MatchClock` reads the clock eight ways — six orange-isolated scales and cutoffs plus two plain upscales — and **the variants vote**: the most common reading wins, and only if at least two agree. Anything outside 30 seconds to 45 minutes, or with 60 or more seconds, gets no vote.

It used to take the first plausible reading from a ladder, which looked safe on the twelve clocks above but wasn't across all 586. Running every variant on every clock showed four lengths it had got wrong: twice the first variant was the odd one out (6:00 for **6:04**, 8:29 for **6:29**), and twice a single fallback reading was trusted when every orange variant had returned nothing (1:48 for **16:48**, 2:57 for **4:57**). The 1:48 one gave a match 17,465 healing in under two minutes — the 100K spike in the healing chart. A wrong length quietly inflates every per-10-minute figure for a match; a blank one is simply left out and can be typed in, so two agreeing readings is the bar. On all 15 contested clocks where two or more variants agreed, the vote was right; 567 of the 586 clocks had three or more variants agreeing with the logged value.

To backfill matches logged before this:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Repair-Durations.ps1"
```

It reads **only** the clock, so hand-corrected names survive, and by default it skips matches that already have a length. That recovered 121 of the 122 blanks, taking the log from 99 to 220 of 221. A time you typed in the dashboard yourself is flagged `DurationConfirmed` and is never overwritten, by this or by a re-scan.

Then run it once with `-Force`, which re-reads the lengths that *did* read, because the old reader was not only silent — it was also wrong about one in five of the times it produced. It read the colon of the white `TIME:` label as a leading `1`, so `8:17` was logged as `18:17` and `5:00` as `15:00`; separately it lost a digit and logged `16:28` as `1:28`. That last one put 18,038 healing into an 88-second match, which is impossible on Moira and was distorting every per-10-minute average built on it. All 20 disagreements were checked against the crops by eye, and the new reader is right on all 20.

One warning about checking this kind of result: eight of the recovered clocks read exactly `10:00`, and none of the previously-working 99 ever had, which looks like a systematic misread. It isn't — all eight are Escort or Hybrid maps that ran their time bank out, and the crops say `10:00` plainly. The old reader's sample was simply too biased to contain one.

### The same match captured twice

A long competitive match can end up photographed more than once — after a round and again at the end — and the scoreboard **accumulates**, so the earlier shot is a partial copy of the later one. Counting both counts the match twice and drags every average toward the partial snapshot.

Tick **Don't count this match** on the earlier capture. It stays in the Matches tab, viewable with its screenshot, but contributes to nothing — the header shows `… · 1 not counted`, and the list strikes it through. That is the right lever for this; renaming the players to junk also works, but it pollutes the roster with fake names, which is exactly how Lisse's matching got broken.

A scan flags the pattern for you, so you don't have to spot it:

```
1 capture(s) look like the same match photographed twice:
  Blizzard World: ScreenShot_..._20-34-44.jpg then ScreenShot_..._20-44-33.jpg 9.8min later,
  with every ally's stats higher in the second.
```

It only reports a pair when the map matches, the same five allies are present, and *every* ally's elims, assists, deaths and damage are no lower in the later shot — monotonic across all five is what separates this from two genuine games with the same group. Across 221 matches it found exactly one, and no false alarms.

## Forgot to start the tracker?

Nothing is lost — the screenshots are still sitting in Overwatch's folder. Scan for them:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1"
```

It looks through Overwatch's own screenshots folder and this app's copy of it, reads anything not already logged, and leaves the rest alone. Safe to run as often as you like.

**`Track-Match.ps1` also does this automatically on startup**, so in practice just starting the tracker catches you up:

```
Catching up on 3 screenshot(s) taken while the tracker wasn't running...
Caught up: 3 match(es) added.
```

Pass `-NoCatchUp` to skip it.

| Option | |
|---|---|
| `-WhatIf` | List what would be read, without reading or changing anything. |
| `-All` | Re-read everything, including screenshots already logged. Worth doing after correcting names — those names are in the roster by then, so previously garbled rows get recognised. |
| `-Path` | Extra folders to look in, on top of the two defaults. |
| `-Fresh` | Rebuild the log from scratch rather than merging into it. |

Ordinary gameplay screenshots get examined once, then recorded in `data/scan-index.json` and skipped from then on, so repeat scans stay quick even with a folder full of them. Matches are keyed by screenshot filename, so scanning never duplicates anything.

## Hero portraits

The dashboard shows a portrait beside each hero. They're copied out of `OW-2d-portraits/` by:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Import-Portraits.ps1"
```

Only the tracked players' own pool gets copied — the ten heroes you three play most, which is all the dashboard ever shows. `-Top N` changes how many, `-All` takes every hero, `-Prune` deletes ones that have dropped off the list.

You shouldn't normally need to run it: `Scan-Screenshots.ps1` and `Track-Match.ps1` both call it after importing, so picking up a new hero adds its portrait on the next capture. A hero with no portrait falls back to an initials badge, so nothing breaks either way.

The PNGs in `assets/heroes/` are a separate thing and stay put — those are the reference images the portrait matcher compares scoreboard crops against. The dashboard uses the webp set instead because it's about a fifth the size.

## How it works

- `capture/Layout.ps1` — finds the scoreboard in each screenshot.
- `capture/Digits.ps1` — reads the stat cells by recognising the digits directly; `assets/digit-templates.json` holds one averaged glyph per digit, built by `capture/Build-DigitTemplates.ps1`.
- `capture/Repair-Stats.ps1` — re-reads only the stats for every logged match.
- `capture/Ocr-Regions.ps1` — Windows OCR (names, map, clock), plus the preprocessing that makes it usable.
- `capture/Roster.ps1` — turning garbled names back into real ones.
- `capture/HeroMatch.ps1` — hero portraits and role glyphs.
- `capture/Read-Scoreboard.ps1` — reads one screenshot into one match record.
- `capture/MatchLog.ps1` — the log, the folder scan and the dashboard's data file.
- `capture/Import-Portraits.ps1` — hero portraits for the dashboard.
- `capture/Import-HeroSamples.ps1`, `capture/Repair-Heroes.ps1` — learning hero portraits from your own captures, and applying them to the log.
- `capture/Repair-Durations.ps1` — re-reads only the match clock, to backfill lengths that never read.
- `assets/heroes/` — reference hero portraits.
- `data/matches.json`, `data/roster.json` — your data. `data/scan-index.json` remembers which screenshots held no scoreboard.
- `screenshots/` — a copy of every screenshot processed, kept so misreads can be checked later.
- `OW-2d-portraits/` — source hero art; `dashboard/public/portraits/` holds the subset actually used.
- `dashboard/` — the Vite app. In `src/`: `db.js` signs in, loads the matches and saves edits; `state.js` holds the filters, map types and stat units; `data.js` the match cache and editing; `charts.js` the line and ranking charts with trend lines; `awards.js` MVP and the milestone tags; `views/` one file per tab; `app.js` the header, bars and tab switching; `tokens.css` and `chartTheme.js` the two themes. `public/` holds the hero portraits the capture scripts generate (`portraits.js`, `portraits/`), and account pictures in `avatars/`.
- `capture/firebase/sync.mjs` — moves matches between `data/matches.json` and the database (its own small npm project; `npm install` there once).
- `firestore.rules` — who can read and edit, to paste into the Firebase console.
- `secrets/` — the service-account key for uploads. Gitignored; never commit it.

### Nothing is calibrated to fixed pixel positions

The scoreboard is a centred table whose width changes with how many perk icons the rows happen to show. Two captures taken minutes apart had their damage column at x=1226 and x=1186. The tracker therefore finds the table's white header bar in each screenshot and works from what the table itself shows:

- **Columns** come from the header labels: `E A D DMG H MIT` sit directly above their columns, so their centres are the column centres. This used to be a fixed offset from the table's right edge, measured on 5v5 tables — and a 6v6 table packs the columns differently (E/A/D 57px apart instead of 66, E landing 88px from where the offset put it), so **every stat in a 6v6 match was read from the wrong place**. The offsets remain as a fallback.
- **Rows** come from the white role icon (shield, bars, cross) at the left of every row, which gives both how many players a team has — five or six — and exactly where each row is. They used to be the team's colour band divided by five, which was wrong for 6v6 and was thrown off by up to 37px by a perk tooltip left open over the table. The band split remains as a fallback.

Across all 586 logged captures the header labels were found every time, and the role icons on all but a handful (one with an ally icon missing, which falls back to the bands). Eight captures turned out to be 6v6.

### How stats are read: recognising the digits, not OCR

Every stat is printed in one fixed font, white on a saturated red or blue row. That is close to the easiest possible case for matching glyphs against templates, and close to the hardest for a document OCR engine — which, by its own behaviour, declines to read a digit sitting alone in whitespace. The old reader worked around that by compositing cells into lines, but across the log it still left **576 death cells unread**, each stored as 0 — that is where "0 deaths" on matches with 8 or 10 came from — and produced values such as **79,488 deaths** for a cell that plainly read 4.

So the stat reader no longer uses OCR at all (`capture/Digits.ps1`):

1. **Find the glyphs.** Ink is the *darkest* of the three colour channels: white text keeps all three high, while the red rows, blue rows and the brighter blue of your own row each have one near zero — so one number separates text from background whatever the team colour. A run of columns holding ink is one glyph. At a loose cutoff antialiasing fused about one pair of digits in 25; at 220 every glyph measured 4–5px (a `1`) or 9–12px (anything else).
2. **Keep only the number.** Digit-height glyphs only (the comma is the one short glyph and is dropped), none touching the top or bottom of the cell, and only the cluster nearest the cell's centre — otherwise the last digit of the next column along arrives on the front (`9,485` read as `39,485`). The font is tabular, so two 1s sit ~9px apart: the cluster limit is 20px, since an 8px limit split `11` in two and read it as 1.
3. **Match each glyph** against ten templates — one averaged glyph per digit, resampled by height to a 16×20 grid. The templates were built from your own captures with no hand-labelling: first from stored values whose digit count matched the cell's glyph count, then re-built from the glyphs those templates read with a wide margin, so the result no longer depends on the old OCR's labels.
4. **Say when it's unsure.** A glyph far from every template, or close to two, flags the cell as unread in the dashboard instead of presenting a guess as fact. No bright glyph at all is Overwatch's dimmed zero — checked rather than assumed: if a looser cutoff finds glyphs that don't read as a single 0, something is covering the cell and it is flagged too.

Measured with templates built from one half of the log and tested on the other (288 captures, ~17,400 cells):

| | Cells |
|---|---|
| Agrees with the stored value | 16,204 |
| Disagrees with the stored value — **checked by eye, recogniser right on all 68** | 68 |
| Stored as unread (0), now read — a 40-cell sample checked by eye, all correct | 1,126 of 1,127 |
| Flagged unsure — both hidden behind an open perk tooltip | 2 |

Then `Repair-Stats.ps1` re-read the whole log (586 matches) and changed 1,986 cells — 903 assists, 566 deaths and 316 elims, mostly cells the OCR had stored as 0 — with a random 60 of them checked against the screenshots, all correct:

| Across the whole log | Before | After |
|---|---|---|
| Cells flagged unread | 2,474 | 2 (both under a perk tooltip) |
| Player rows with 0 deaths | 736 | 120 (a random 30 checked: all genuinely 0) |
| Impossible values (e.g. 79,488 deaths) | 41 | 0 |

It also found eight 6v6 matches logged as 5v5 and re-read them in full. One more catch from that run: digits in a 6v6 table are 13px tall, not 15, so the expected digit height is now a fraction of the row height — a fixed 15px threw out every `1` in 6v6 matches (11,371 read as 3) without flagging it.

The worst glyph distance on any agreeing cell was 0.268 against a 0.30 threshold, and the smallest margin 0.121 against 0.05. It also agrees with 11 of the 12 stats corrected by hand; the twelfth was typed as 6 where the screenshot shows 4 (the 6 is the death count in the row above).

### What can't be in a name

Two facts about Overwatch names do a lot of work, because anything violating them is provably an OCR error rather than a possibility to weigh:

- **Letters and digits only** — no punctuation, no spaces. So a `/` in a read is never a slash; it's the italic capital I. Same for `$`→S, `(`→C.
- **The scoreboard renders every name in capitals.** So a lowercase letter is always a misread and can be folded away safely. That also means `ß`, which has no capital form at all, can never be on screen — it's the italic A, which is exactly what the captures show (`CRßB/SBßD` is CRABISBAD).

The same rule sorts out the player's *title*, printed under their name in Title Case: a mostly-lowercase token in the crop is the title bleeding in, not the name.

### How the outcome is worked out

The VICTORY/DEFEAT banner is drawn *behind* the table, and the clean view of it is the gap between the two teams: VICTORY in dark olive-gold, DEFEAT in dark red. The reader measures what share of that strip (from just right of `VS` to the table's edge) is each colour. When a banner is there it isn't close — over 586 captures a VICTORY covered **29–35%** of the strip in gold, and with no banner the gold share was **0–5%**, nothing in between. DEFEAT is thinner lettering: 0.3–6% red and no gold. A heavier red is a wash, not lettering — one banner style tints the whole gap red even on a win.

It **doesn't guess** when there's no banner, which is about half of all screenshots (taken before it appears or after it fades); there is nothing else on the scoreboard that says who won. Those log as **Unknown**, to set on the website in one click. The previous reader did guess, and got it badly wrong: its strip clipped a few pixel rows of the red enemy team, which it took for DEFEAT, and its gold test rejected any pixel whose green edged above red — every pixel of that olive gold. Of 194 matches set to a win by hand it called 165 losses. The new one agreed with all 280 unchecked results where a banner shows, and contradicted only three hand-set results — each one where the banner on screen disagrees with the hand-set value (DEFEAT on two recorded wins, 22 Aug 17:18 and 4 Sep 20:51; VICTORY on a recorded loss, 4 Sep 19:15).

## Checking accuracy after changes

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Test-Accuracy.ps1"
```

Scores the reader against hand-transcribed ground truth for the captures in `screenshots/` (`capture/testdata/ground-truth.json`) and prints a diff of everything it got wrong. `-SeedNames` pre-loads the correct names to measure how well the roster matcher recognises them; `-Verbose` shows the raw OCR behind each name.

Current scores across the five sample captures (300 stat values, 50 players). Two of the five are the held scoreboard and three are the "ENDORSE PLAYERS" end screen, whose table sits elsewhere — both are handled:

| Field | Cold start | After names corrected once |
|---|---|---|
| Map, match length, team, role | **100%** | 100% |
| Outcome | **4/5** — the fifth has no banner on screen and reads Unknown, rather than a guess | same |
| Elims, assists, deaths, damage, healing, mitigated | **50/50** each | same |
| *All stats* | ***300/300*** (was 296/300 with OCR) | same |
| Hero | 21/25 | 21/25 |
| Player name | 15/50 | **42/50** (42/46 excluding Cyrillic) |

Five captures is a small sample for stats; the held-out measurement over 17,400 cells under *How stats are read* is the stronger evidence.

## Known limitations

- **Names are the weak point.** Windows OCR is poor on this font. The roster learns, so this improves with use, but a stranger's first appearance is often garbled.
- **Non-Latin names need a matching OCR language pack.** Cyrillic names come through as approximate Latin. Adding Russian under Windows Settings > Time & Language > Language & region (with Optical character recognition included) would help.
- **Hero portraits are matched against default art, so skins can fool it.** One of the sample captures has a Roadhog skin that matches Mauga instead. The role glyph is read separately and is reliable, which keeps wrong guesses within the right role.
- `assets/heroes/` has no portrait for Junkrat, so he can never be matched.
- **Close perk tooltips before taking the screenshot.** A tooltip left open over the table hides whatever is under it; those cells are flagged as unread rather than guessed, but they can only be filled in by hand.
- **The stat templates were built from 2560×1440 captures.** Glyphs are resampled by height so other resolutions should work, but that is untested; `Build-DigitTemplates.ps1` rebuilds them from whatever you have logged.
- **Per-10-minute figures use the in-HUD match clock**, which is a good rate comparison rather than an exact stat. Matches where the clock couldn't be read are excluded from those rates rather than skewing them.
- **Win/loss needs the banner on screen.** Screenshots taken after it fades log as Unknown. Results stored before the reader was fixed (18 Dec 2026) are the old reader's guesses wherever no banner shows — 97 losses and 8 wins among matches nobody has checked — and were deliberately left as they are, to correct on the website as you come across them.
- **Screenshots aren't online.** The dashboard shows a match's screenshot only when run locally (`npm run dev`), from `screenshots\`.
