// Match awards: MVP, plus "most damage" and the like, per match.
//
// The MVP score has to be fair across roles - a support will never top the
// damage chart and a DPS will never top healing. So every stat is judged
// against what is normal *for that role*: how many standard deviations above
// a typical tank / DPS / support this game was, per 10 minutes, with every
// match in the log as the reference. Deaths count the other way. Each role
// then weighs the stats that are its job (healing and assists for supports,
// mitigation for tanks, damage and eliminations for DPS). The combined score
// is ranked against every game played in that role, and the player whose
// game ranks highest in the match is MVP.
//
// The first version measured each stat against the best in the lobby
// instead, and it wasn't fair: a team has one tank, so mitigation is barely
// contested, while four DPS fight over the top damage. Over 583 matches tanks
// - 20% of players - took 41% of MVPs, and DPS - 40% of players - took 10%.

const WEIGHTS = {
  DPS:     { Elims: 1.0, Damage: 1.0, Assists: 0.4, Deaths: 1.0, Healing: 0.2, Mitigated: 0.1 },
  Tank:    { Elims: 0.8, Damage: 0.8, Assists: 0.5, Deaths: 1.0, Healing: 0.2, Mitigated: 1.2 },
  Support: { Elims: 0.6, Damage: 0.5, Assists: 1.2, Deaths: 1.0, Healing: 1.4, Mitigated: 0.1 },
};

const AWARDS = [
  ['Damage', 'Most damage'], ['Healing', 'Most healing'], ['Elims', 'Most eliminations'],
  ['Assists', 'Most assists'], ['Mitigated', 'Most mitigated'],
];

const STAT_LIST = ['Elims', 'Assists', 'Deaths', 'Damage', 'Healing', 'Mitigated'];
const num = (p, s) => Number(p[s]) || 0;
const roleOf = p => (WEIGHTS[p.Role] ? p.Role : 'DPS');

const cache = new Map();
let baseline = null;
export function clearAwards() { cache.clear(); baseline = null; }

// Mean and spread of each stat per 10 minutes, per role, over every timed
// match. A match without a length is scored as if it ran the typical length.
function baselines() {
  if (baseline) return baseline;
  const acc = {}, lengths = [];
  for (const m of OW_DATA) {
    if (m.Excluded || !m.DurationSeconds) continue;
    lengths.push(m.DurationSeconds);
    const k = 600 / m.DurationSeconds;
    for (const p of m.Players) {
      const role = roleOf(p);
      acc[role] = acc[role] || {};
      for (const s of STAT_LIST) {
        const a = acc[role][s] = acc[role][s] || { n: 0, sum: 0, sq: 0 };
        const v = num(p, s) * k;
        a.n++; a.sum += v; a.sq += v * v;
      }
    }
  }
  const stats = {};
  for (const [role, byStat] of Object.entries(acc)) {
    stats[role] = {};
    for (const [s, a] of Object.entries(byStat)) {
      const mean = a.sum / a.n;
      // A floor on the spread, so a stat a role almost never has (healing on
      // a DPS) can't turn a handful of points into a huge score.
      stats[role][s] = { mean, sd: Math.max(Math.sqrt(Math.max(0, a.sq / a.n - mean * mean)), 1e-6, mean * 0.25) };
    }
  }
  lengths.sort((a, b) => a - b);
  baseline = { stats, typicalLength: lengths[Math.floor(lengths.length / 2)] || 600, composite: {} };

  // Then every game's combined score, per role, so a game is finally judged
  // by its percentile among all games in that role. Judging by distance from
  // the average still favoured the role with the most extreme games - DPS,
  // whose big damage games swing further than healing games do. Percentiles
  // are spread the same way for every role by construction. Over 583
  // matches the shares come out at tanks 21%, DPS 45%, supports 35% of MVPs
  // for 20 / 40 / 40% of players; what's left is likely the games rather
  // than the formula - two supports on a team split the healing and assists
  // between them, so both standing out at once is rarer than for two DPS.
  const comp = {};
  for (const m of OW_DATA) {
    if (m.Excluded || !m.DurationSeconds) continue;
    for (const p of m.Players) {
      const c = rawScore(p, 600 / m.DurationSeconds);
      if (c === null) continue;
      (comp[roleOf(p)] = comp[roleOf(p)] || { all: [] }).all.push(c);
    }
  }
  for (const [role, a] of Object.entries(comp)) baseline.composite[role] = a.all.sort((x, y) => x - y);
  return baseline;
}

// Where a combined score sits among every game played in that role, 0..1.
function percentile(sorted, value) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < value) lo = mid + 1; else hi = mid; }
  return lo / sorted.length;
}

// The weighted sum of a player's per-stat scores, before the per-role
// standardising. k converts the match's totals to per 10 minutes.
function rawScore(p, k) {
  const role = roleOf(p);
  let total = 0, weight = 0;
  for (const [stat, wt] of Object.entries(WEIGHTS[role])) {
    const ref = baseline.stats[role]?.[stat];
    if (!ref) continue;
    const z = (num(p, stat) * k - ref.mean) / ref.sd;
    total += wt * (stat === 'Deaths' ? -z : z);
    weight += wt;
  }
  return weight ? total / weight : null;
}

// { scores: Map(slot -> score), mvp: slot|null, tags: Map(slot -> [label]) }
export function matchAwards(match) {
  if (cache.has(match.Id)) return cache.get(match.Id);
  const players = match.Players;
  const max = s => Math.max(...players.map(p => num(p, s)));
  const best = {};
  for (const s of ['Elims', 'Assists', 'Damage', 'Healing', 'Mitigated']) best[s] = max(s);
  const fewestDeaths = Math.min(...players.map(p => num(p, 'Deaths')));

  const base = baselines();
  const k = 600 / (match.DurationSeconds || base.typicalLength);
  const scores = new Map();
  for (const p of players) {
    const c = rawScore(p, k);
    const ref = base.composite[roleOf(p)];
    // The tiny raw-score term only breaks ties between two record games.
    scores.set(p.Slot, c === null || !ref ? -Infinity : percentile(ref, c) + c * 1e-9);
  }

  const tags = new Map(players.map(p => [p.Slot, []]));
  let mvp = null, top = -Infinity;
  for (const [slot, s] of scores) if (s > top) { top = s; mvp = slot; }
  if (mvp !== null) tags.get(mvp).push('MVP');
  // Only an outright leader gets a "most" tag; a tie for top is no award.
  for (const [stat, label] of AWARDS) {
    if (!best[stat]) continue;
    const leaders = players.filter(p => num(p, stat) === best[stat]);
    if (leaders.length === 1) tags.get(leaders[0].Slot).push(label);
  }
  const fewest = players.filter(p => num(p, 'Deaths') === fewestDeaths);
  if (fewest.length === 1) tags.get(fewest[0].Slot).push('Fewest deaths');

  const result = { scores, mvp, tags };
  cache.set(match.Id, result);
  return result;
}

// ---------------------------------------------------------------------------
// Personal milestones - fixed bars, not a comparison with the lobby
// ---------------------------------------------------------------------------

// Per 10 minutes. The same bars for damage and healing.
const TIERS = [['Diamond', 15000], ['Gold', 13000], ['Silver', 10000], ['Bronze', 8000]];

// [{ label, tier }] for one player's game. Needs the match length: without
// it there's no rate to judge, so no milestones rather than a guess.
export function milestones(player, seconds) {
  if (!seconds) return [];
  const out = [];
  // Fewer than one death per five minutes.
  if ((Number(player.Deaths) || 0) * 300 < seconds) out.push({ label: 'Unkillable', tier: 'unkillable' });
  for (const [stat, word] of [['Damage', 'damage'], ['Healing', 'healing']]) {
    const rate = (Number(player[stat]) || 0) / (seconds / 600);
    const hit = TIERS.find(([, floor]) => rate >= floor);
    if (hit) out.push({ label: `${hit[0]} ${word}`, tier: hit[0].toLowerCase() });
  }
  return out;
}
