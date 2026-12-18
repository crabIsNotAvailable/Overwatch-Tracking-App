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
# Start the tracker and leave it open while you play. Catches up on anything
# missed since last time, then logs each new screenshot as you take it.
powershell -ExecutionPolicy Bypass -File "capture\Track-Match.ps1"

# Open the dashboard. Opening index.html straight from disk no longer works
# since the move to Vite; it has to be served. First time only: npm install.
cd dashboard
npm run dev          # http://localhost:5173, reloads as files change
```

Other dashboard commands, also from `dashboard\`: `npm run build` writes the site to `dashboard\dist\`, and `npm run preview` serves that build at http://localhost:4173. Screenshots stay in `screenshots\` and are served to both by a small middleware in `vite.config.js`; they are not copied into the build. A terminal opened before Node was installed won't find `npm` until it is reopened. If PowerShell says *npm.ps1 cannot be loaded because running scripts is disabled*, type `npm.cmd` instead of `npm` (e.g. `npm.cmd run dev`), or allow local scripts once with `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`.

**Catching up and correcting**

```powershell
# Read any matches captured while the tracker wasn't running.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1"

# Write the dashboard's "Download corrections" file back into your data,
# and teach the name matcher.
powershell -ExecutionPolicy Bypass -File "capture\Apply-Corrections.ps1"

# Re-read every screenshot with the corrected names now in the roster.
powershell -ExecutionPolicy Bypass -File "capture\Scan-Screenshots.ps1" -All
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

**3. Run the tracker.** PowerShell blocks unsigned scripts by default, so start it with:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Track-Match.ps1"
```

Leave that window open while you play. It prints `Overwatch match tracker running.` when ready.

**4. Capture a match.** With the post-match scoreboard on screen, press your screenshot key. Within a couple of seconds you'll see the map, the outcome and your own line printed back:

```
[OK] ScreenShot_26-08-21_15-00-03-000.jpg
     map: PUSH | NEW QUEEN STREET  outcome: AllyWin  length: 4:09
     CrabisBad on Emre: 14/0/2, 4714 dmg
```

Catching the fading VICTORY!/DEFEAT! banner is helpful but no longer required — see *How the outcome is worked out* below. The scoreboard is located in each screenshot from its own edges, so there is nothing to calibrate and other resolutions work without changes.

**5. Open the dashboard** — double-click `dashboard/index.html`. It reads `dashboard/data.js`, rewritten after every capture, so just refresh after a session.

## The dashboard

Two themes, switched with the round sun/moon button at the top right: **light** in white and blush pink, and **dark** in blue-black and violet. It follows your system setting until you pick one, then remembers the choice. Every colour lives in `dashboard/src/tokens.css`, and the charts read theirs from the same place through `src/chartTheme.js`, so the two can't drift apart. All text meets WCAG AA contrast in both, and the three chart series stay distinguishable for colour-blind readers. Each stat keeps its colour everywhere: elims and damage in the first series colour, assists and healing in the second, deaths in the third.

**Overview** — one tracked player at a time. Matches, win rate, elims+assists per death, and damage, healing and deaths in whichever unit you pick; four charts of your form over time; and per-hero and per-map breakdowns with win rates.

Pick a hero from the row of portraits under the player chips (or click a row in the *By hero* table) and everything above narrows to that hero — tiles, all four charts, and the per-map table. Click it again, or **All heroes**, to go back.

#### Per 10 minutes, per match, or per life

A per-match total says less than it looks like it does. The log's matches run from 2:57 to 19:51, so a 19-minute Eichenwalde grind and a 5-minute Lijiang hold produce very different totals from identical play, and averaging them together mostly measures how long your games happened to be. **Per 10 minutes is therefore the default.** The **Show stats** chips switch every table, tile and chart between three units:

| Unit | What it answers | CrabisBad's damage |
|---|---|---|
| **Per 10 min** (default) | Output at a fixed rate of play | 8,622 |
| Per match | The raw scoreboard average | 7,905 |
| Per life | How much you get done before dying | 1,689 |

Per life divides by *deaths + 1*, since you play one more life than you lose. It answers a different question from the other two, and the two disagree in a useful way: a game spent trading yourself away shows a healthy per-10 and a poor per-life. Deaths itself stays a per-match count in that mode — dividing deaths by lives would print ≈1.0 for everybody — and the column header says `/ match` so the unit is never ambiguous.

The choice is remembered in the browser. Untimed matches are dropped from per-10 figures rather than counted as zero, which is why a hero can show *3 games* next to a dash; they still count towards the match total.

#### The two support charts

Alongside elims/assists/deaths and damage, the front page carries **healing** and **deaths** as charts of their own, laid out two across rather than four in a row — four on one row left each chart too narrow to read a 219-point line in — and tall enough not to be a letterbox at that width. They stack to a single column under 900px. Deaths gets one because on the combined chart a 7-death line sits squashed under a 25-elim line and you cannot read its shape.

Healing needs a filter, because a damage hero's healing is zero and plotting those games flattens every real point into the floor. Rows below **2,000 healing per 10 minutes** are excluded, which is a clean split in practice: across the tracked players it keeps 223 of 226 support games and drops 5 of their 6 tank games. Per player it sorts the heroes correctly with no tuning — Illari, Juno, Ana, Moira, Kiriko and Mizuki kept; Cassidy, Freja, Ashe, Pharah, Reaper, Bastion, Winston and Sigma dropped. The test is always applied in per-10 terms even when you are displaying per-match or per-life numbers, because it is identifying support games, not formatting a figure. The chart and the healing tile both disappear for a player with no support games rather than leading with a confident "12 healing per 10 minutes".

**Clicking a point in any chart opens that match.** Spotting an outlier and then having to hunt for it by date was the tedious part; now the point is the link. It switches to the Matches tab, resets the hero and map filters to whatever guarantees the match is visible, selects it and scrolls it into view. The cursor turns to a pointer over a point, since nothing else on the page is clickable without being marked as such.

**Matches** — every capture, and the full ten-player scoreboard as it was read, with the source screenshot underneath so any figure can be checked against the image it came from. Every field is editable; click the screenshot to open it full size.

Filter the history with the same chips as the Overview: a button per tracked player, then a row of hero portraits **scoped to whoever is selected**, so you see their pool rather than every hero in the data. Map stays a dropdown, since there are a lot of them. Player and hero combine on the same row — picking Lisse and Juno means "matches where Lisse played Juno", not "matches containing both somewhere".

Each row in the list shows the match **length** above the win/loss badge, and that player's **hero and their elims/assists/deaths** for the match, so the history is scannable without opening anything. It starts on you and follows the chips: click Lisse and every row switches to her hero and line.

The list and the detail pane scroll **independently** and together fill the window, so paging through matches never drags the screenshot around, and reaching the screenshot never moves the list.

Editing a field no longer rebuilds the page. Corrections used to trigger a full re-render — both charts and all three tabs, which meant the row under your cursor was destroyed and recreated on every change. Now an edit updates only what it changed, and the tabs you aren't looking at refresh when you next open them. The corrected dataset is also built once per change rather than the seven times per render it was costing before (~2,200 player objects each time).

**Everyone seen** — every player the tracker has come across, with a box to correct their name. It carries its own copy of the **Show stats** chips, so the unit can be changed from whichever tab you are reading.

### Correcting misreads, and why it's worth doing once

Overwatch's italic condensed font is hard on Windows' OCR. Numbers come out reliably; names often don't, especially for strangers you've only seen once.

So the dashboard flags what it wasn't sure about:

| Marker | Meaning |
|---|---|
| Amber box around a number | There was a value on screen here but it couldn't be read. Not a zero — an unknown. |
| Dashed box around a name | OCR wasn't confident. |
| Green box | Your own correction. |

Fix anything wrong, click **Download corrections**, then run:

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Apply-Corrections.ps1"
```

It finds the downloaded file automatically (in your Downloads folder or in `data\`) and writes your edits into `data/matches.json`.

The part that compounds: a corrected name goes into `data/roster.json` as **confirmed**, and the OCR text it replaced is stored as an **alias**. Every future capture of that player is then recognised automatically. Across the five sample captures, names go from 13/50 correct on a cold start to 42/50 once corrected — and 42/46 ignoring the Cyrillic names, which need a language pack.

### Getting heroes right

Portraits are matched against the art in `assets/heroes/`, which is framed differently from the scoreboard tile — more helmet and shoulders, less face. For most heroes that still works. For some it doesn't: **Juno scored 1.492 against Jetpack Cat's 1.490**, a literal cat winning by 0.002, so 31 of Lisse's Juno games were logged as Jetpack Cat. Jetpack Cat had become the 4th most common hero in the data.

The fix is per-hero rather than a global tweak: keep crops **from the game itself** as extra references. The same hero's tile then matches at a distance of about 0.002 instead of 1.49.

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Import-HeroSamples.ps1"
```

This labels itself. The post-match panel prints *your own* hero as text, so for your row the answer is known independently of the portrait — one reliable sample per capture, no manual work. It also gave the only trustworthy labels available in bulk, which is what made it possible to tune the matcher against real data instead of a handful of hand-picked rows.

Heroes only your teammates play can't be labelled that way. For those, correct the hero once in the dashboard: `Apply-Corrections.ps1` keeps the crop as a sample, and every later capture of that hero matches on it. Then:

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
- `dashboard/` — the Vite app. `src/` is the code (`tokens.css` and `chartTheme.js` hold the two themes); `public/` holds the files the capture scripts generate (`data.js`, `portraits.js`, `portraits/`), which load as plain scripts before the app.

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

The VICTORY!/DEFEAT! banner is drawn *behind* the table, so only the slice crossing the gap between the two teams shows, in dark gold or dark red on near-black. Its brightness barely differs from the background, and even after isolating the letters the engine spells VICTORY as `VILIUffJ`.

Its colour, though, is unmistakable: the gap measured 7666 red pixels against 24 gold on a defeat, and 1091 gold against 414 red on a victory. So the outcome is classified by colour, with OCR as a fallback. If the banner has already faded the match logs as Unknown, and you can set it in the Matches tab.

## Checking accuracy after changes

```powershell
powershell -ExecutionPolicy Bypass -File "capture\Test-Accuracy.ps1"
```

Scores the reader against hand-transcribed ground truth for the captures in `screenshots/` (`capture/testdata/ground-truth.json`) and prints a diff of everything it got wrong. `-SeedNames` pre-loads the correct names to measure how well the roster matcher recognises them; `-Verbose` shows the raw OCR behind each name.

Current scores across the five sample captures (300 stat values, 50 players). Two of the five are the held scoreboard and three are the "ENDORSE PLAYERS" end screen, whose table sits elsewhere — both are handled:

| Field | Cold start | After names corrected once |
|---|---|---|
| Map, match length, outcome, team, role | **100%** | 100% |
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
- **Corrections live in your browser** until you download them and run `Apply-Corrections.ps1`. They're per-device until then.
