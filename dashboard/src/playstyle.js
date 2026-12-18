// Playstyles: what kind of player the numbers describe.
//
// Everything is measured against the lobbies in the log. Each stat of a game,
// per 10 minutes, gets a percentile among every game played *in the same
// role* by anyone in any tracked match (the strangers are most of that). So
// "elims 80" on a DPS game means more eliminations than 80% of DPS games in
// these lobbies. Deaths work the same way: a low percentile is few deaths.
//
// A game earns a playstyle when its percentiles fit a profile (Assassin =
// lots of eliminations and few deaths). An account's playstyles are the ones
// it earns more often than the lobby does: "Assassin in 24% of your games,
// 2.6x as often as other players in the same roles".
//
// Then a few account-level traits that only make sense over many games:
// Coin Flip / Steady, Flex, One-Trick, Grinder, Closer, Momentum ...

const ROLES = ['Tank', 'DPS', 'Support'];
const STATS = ['Elims', 'Assists', 'Deaths', 'Damage', 'Healing', 'Mitigated'];
const num = (p, s) => Number(p[s]) || 0;
const roleOf = p => (ROLES.includes(p.Role) ? p.Role : 'DPS');

// ---------------------------------------------------------------------------
// The per-game playstyles
// ---------------------------------------------------------------------------

// `fit(p)` returns how comfortably a game clears the bar (> 0 fits), from
// the game's percentiles p (0-100). `roles` limits a style to the roles
// where the stat is the job.
export const PLAYSTYLES = [
  { id: 'assassin', name: 'Assassin', profile: 'High eliminations, low deaths',
    blurb: 'Gets kills and rarely goes down. Precise, efficient and hard to catch.',
    fit: p => Math.min(p.Elims - 75, 30 - p.Deaths) },
  { id: 'teamfighter', name: 'Teamfighter', profile: 'High eliminations and high assists',
    blurb: 'In the middle of every fight and involved in almost every kill.',
    fit: p => Math.min(p.Elims - 75, p.Assists - 75) },
  { id: 'berserker', name: 'Berserker', profile: 'High eliminations, high deaths',
    blurb: 'Charges into every fight. Racks up kills but pays for it with plenty of deaths.',
    fit: p => Math.min(p.Elims - 70, p.Deaths - 70) },
  { id: 'demolisher', name: 'Demolisher', profile: 'Very high damage',
    blurb: 'Deals huge amounts of damage and breaks down the enemy team.',
    fit: p => p.Damage - 85 },
  { id: 'glasscannon', name: 'Glass Cannon', profile: 'High damage, high deaths',
    blurb: 'Hits as hard as anyone in the lobby, and breaks just as easily.',
    fit: p => Math.min(p.Damage - 75, p.Deaths - 75) },
  { id: 'medic', name: 'Medic', profile: 'Very high healing', roles: ['Support'],
    blurb: 'Keeps teammates alive with consistently strong healing output.',
    fit: p => p.Healing - 85 },
  { id: 'combatmedic', name: 'Combat Medic', profile: 'High healing and high damage', roles: ['Support'],
    blurb: 'Heals big and still finds time to hit hard. Equally dangerous to both teams.',
    fit: p => Math.min(p.Healing - 70, p.Damage - 70) },
  { id: 'juggernaut', name: 'Juggernaut', profile: 'Very high damage mitigated', roles: ['Tank'],
    blurb: 'Soaks up damage and holds the front line so the team can push.',
    fit: p => p.Mitigated - 85 },
  { id: 'guardian', name: 'Guardian', profile: 'High assists, low deaths',
    blurb: 'Sets up teammates, supports fights and stays alive through them.',
    fit: p => Math.min(p.Assists - 75, 30 - p.Deaths) },
  { id: 'bulletproof', name: 'Bulletproof', profile: 'Very low deaths',
    blurb: 'Almost impossible to take down. Stays in the fight and keeps the enemy waiting for a pick that never comes.',
    fit: p => 15 - p.Deaths },
  { id: 'survivor', name: 'Survivor', profile: 'Low eliminations, very low deaths',
    blurb: 'Plays it safe and stays alive. Low risk, and a quieter scoreboard.',
    fit: p => Math.min(35 - p.Elims, 20 - p.Deaths) },
];
const STYLE_BY_ID = Object.fromEntries(PLAYSTYLES.map(s => [s.id, s]));
export const styleById = id => STYLE_BY_ID[id];
const allowed = (style, role) => !style.roles || style.roles.includes(role);

// ---------------------------------------------------------------------------
// Distributions: every timed game, per role, per stat
// ---------------------------------------------------------------------------

let dist = null;
let lobbyRates = null;
export function clearPlaystyle() { dist = null; lobbyRates = null; lobbyGap = null; }

function distributions() {
  if (dist) return dist;
  dist = {};
  for (const r of ROLES) { dist[r] = {}; for (const s of STATS) dist[r][s] = []; }
  for (const m of OW_DATA) {
    if (m.Excluded || !m.DurationSeconds) continue;
    const k = 600 / m.DurationSeconds;
    for (const p of m.Players) for (const s of STATS) dist[roleOf(p)][s].push(num(p, s) * k);
  }
  for (const r of ROLES) for (const s of STATS) dist[r][s].sort((a, b) => a - b);
  return dist;
}

// Share of the sorted list below `value`, ties counted half: 0-100.
function pct(sorted, value) {
  if (!sorted.length) return 50;
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < value) lo = mid + 1; else hi = mid; }
  let eq = lo;
  while (eq < sorted.length && sorted[eq] === value) eq++;
  return (lo + (eq - lo) / 2) / sorted.length * 100;
}

// { Elims: 0-100, ... } for one player's game, or null without a length.
export function gamePercentiles(player, seconds) {
  if (!seconds) return null;
  const d = distributions()[roleOf(player)];
  const k = 600 / seconds;
  const out = {};
  for (const s of STATS) out[s] = pct(d[s], num(player, s) * k);
  return out;
}

// Every playstyle this game fits, best fit first: [{ style, fit }].
export function gameStyles(player, seconds) {
  const p = gamePercentiles(player, seconds);
  if (!p) return [];
  const role = roleOf(player);
  return PLAYSTYLES.filter(s => allowed(s, role)).map(style => ({ style, fit: style.fit(p) }))
    .filter(x => x.fit > 0).sort((a, b) => b.fit - a.fit);
}

// The one playstyle a match row shows: the best fit, or null.
export function gamePlaystyle(player, seconds) {
  const styles = gameStyles(player, seconds);
  return styles.length ? styles[0].style : null;
}

// How often each playstyle shows up per role across every game in the log -
// the yardstick an account's own rates are compared with.
function lobby() {
  if (lobbyRates) return lobbyRates;
  const counts = {}, games = {};
  for (const r of ROLES) { counts[r] = {}; games[r] = 0; for (const s of PLAYSTYLES) counts[r][s.id] = 0; }
  for (const m of OW_DATA) {
    if (m.Excluded || !m.DurationSeconds) continue;
    for (const p of m.Players) {
      const role = roleOf(p);
      games[role]++;
      for (const { style } of gameStyles(p, m.DurationSeconds)) counts[role][style.id]++;
    }
  }
  lobbyRates = {};
  for (const r of ROLES) {
    lobbyRates[r] = {};
    for (const s of PLAYSTYLES) lobbyRates[r][s.id] = games[r] ? counts[r][s.id] / games[r] : 0;
  }
  return lobbyRates;
}

// ---------------------------------------------------------------------------
// An account's profile
// ---------------------------------------------------------------------------

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// A single 0-100 "how well did this game go for its role" number: the
// percentiles of the stats that are the role's job, deaths counted the other
// way round.
function performance(player, seconds) {
  const p = gamePercentiles(player, seconds);
  if (!p) return null;
  const role = roleOf(player);
  const main = role === 'Support' ? [p.Healing, p.Assists, p.Damage] : role === 'Tank' ? [p.Damage, p.Mitigated, p.Elims] : [p.Elims, p.Damage, p.Damage];
  return mean([...main, 100 - p.Deaths]);
}

// The gap between an average win and an average loss, in performance points,
// over a set of games. Everyone plays better in wins; the question is by how
// much compared with everyone else.
function winLossGap(rows) {
  const w = [], l = [];
  for (const r of rows) {
    if (r.won === null) continue;
    const v = performance(r.player, r.match.DurationSeconds);
    if (v === null) continue;
    (r.won ? w : l).push(v);
  }
  return { gap: w.length && l.length ? mean(w) - mean(l) : null, wins: w.length, losses: l.length, win: mean(w), loss: mean(l) };
}
let lobbyGap = null;
function lobbyWinLossGap(allRows) {
  if (lobbyGap === null) lobbyGap = winLossGap(allRows).gap;
  return lobbyGap;
}

const SESSION_GAP_MS = 45 * 60000;   // a longer break starts a new session
export function sessions(rows) {
  const out = [];
  let cur = null, last = -Infinity;
  for (const r of rows) {
    const t = new Date(r.match.Timestamp).getTime();
    if (t - last > SESSION_GAP_MS) { cur = []; out.push(cur); }
    cur.push(r); last = t;
  }
  return out;
}

const winPct = rows => {
  const d = rows.filter(r => r.won !== null);
  return d.length ? { pct: d.filter(r => r.won).length / d.length * 100, n: d.length } : { pct: null, n: 0 };
};

// rows: the account's games (oldest first); all: every row in the log.
export function playerProfile(rows, all) {
  const timed = rows.filter(r => r.match.DurationSeconds);
  const roleGames = Object.fromEntries(ROLES.map(r => [r, timed.filter(x => roleOf(x.player) === r).length]));
  const rates = lobby();

  // Playstyles earned more often than the lobby earns them.
  const styles = PLAYSTYLES.map(style => {
    const eligible = timed.filter(r => allowed(style, roleOf(r.player)));
    if (!eligible.length) return null;
    const hits = eligible.filter(r => gameStyles(r.player, r.match.DurationSeconds).some(x => x.style.id === style.id)).length;
    // What the lobby would score with the same mix of roles.
    const expected = eligible.reduce((a, r) => a + rates[roleOf(r.player)][style.id], 0) / eligible.length;
    const rate = hits / eligible.length;
    // 'excess': the extra games it accounts for, as a share of all your timed
    // games - so 15 big games out of 33 on tank can't outrank 120 on DPS.
    return { style, hits, games: eligible.length, rate, expected, lift: expected ? rate / expected : 0,
             excess: (hits - expected * eligible.length) / Math.max(1, timed.length) };
  }).filter(Boolean);
  const earned = styles.filter(s => s.games >= 15 && s.hits >= 4 && s.rate >= 0.08 && s.lift >= 1.25 && s.excess >= 0.01)
    .sort((a, b) => b.excess - a.excess);

  const traits = [];
  const add = (id, name, blurb, evidence) => traits.push({ id, name, blurb, evidence });

  // Coin Flip / Steady.
  const g = winLossGap(timed), lg = lobbyWinLossGap(all);
  if (g.gap !== null && lg && g.wins >= 10 && g.losses >= 10) {
    const ratio = g.gap / lg;
    if (ratio >= 1.35) add('coinflip', 'Coin Flip', 'Unpredictable. Dominates some games and struggles in others, so you never know which version shows up.',
      `Your wins and losses are ${ratio.toFixed(1)}x further apart than the lobby's.`);
    else if (ratio <= 0.7) add('steady', 'Steady', 'Plays the same game win or lose. The scoreboard barely moves with the result.',
      `Your wins and losses are only ${Math.round(ratio * 100)}% as far apart as the lobby's.`);
  }

  // Role spread.
  const total = rows.length;
  const byRole = Object.fromEntries(ROLES.map(r => [r, rows.filter(x => roleOf(x.player) === r).length]));
  const mainRole = ROLES.slice().sort((a, b) => byRole[b] - byRole[a])[0];
  if (total >= 20 && ROLES.every(r => byRole[r] / total >= 0.2)) {
    add('flex', 'Flex', 'Fills whatever the team needs. Comfortable on tank, damage and support.',
      ROLES.map(r => `${Math.round(byRole[r] / total * 100)}% ${r}`).join(' · '));
  } else if (total >= 20 && byRole[mainRole] / total >= 0.8) {
    add('main', `${mainRole} Main`, `Lives in the ${mainRole.toLowerCase()} role and knows it inside out.`,
      `${Math.round(byRole[mainRole] / total * 100)}% of games on ${mainRole}.`);
  }

  // Hero pool.
  const heroCounts = new Map();
  for (const r of rows) if (r.player.Hero && r.player.Hero !== 'Unknown') heroCounts.set(r.player.Hero, (heroCounts.get(r.player.Hero) || 0) + 1);
  const heroes = [...heroCounts].sort((a, b) => b[1] - a[1]);
  if (heroes.length && total >= 20) {
    const [top, n] = heroes[0];
    const pool = heroes.filter(([, c]) => c / total >= 0.05).length;
    if (n / total >= 0.4) add('onetrick', 'One-Trick', `Picks ${top} and makes it work.`, `${top} in ${Math.round(n / total * 100)}% of games.`);
    else if (pool >= 7) add('pool', 'Swiss Army Knife', 'A deep hero pool. Has an answer for whatever the enemy picks.', `${pool} heroes with 5%+ of your games.`);
  }

  // Sessions.
  const sess = sessions(rows);
  const avgSession = mean(sess.map(s => s.length)) || 0;
  const longest = Math.max(0, ...sess.map(s => s.length));
  if (sess.length >= 5 && (avgSession >= 4.5 || longest >= 14)) {
    add('grinder', 'Grinder', 'Queues up and stays. Long sessions are the norm, not the exception.',
      `${avgSession.toFixed(1)} games per session on average, longest ${longest} in a row.`);
  }

  // Game length.
  const long = winPct(rows.filter(r => r.match.DurationSeconds >= 900));
  const short = winPct(rows.filter(r => r.match.DurationSeconds && r.match.DurationSeconds < 600));
  if (long.n >= 10 && short.n >= 10) {
    if (long.pct - short.pct >= 10) add('closer', 'Closer', 'Gets better as the game drags on. The longer the fight, the more likely the win.',
      `${Math.round(long.pct)}% win rate in games over 15 minutes, ${Math.round(short.pct)}% in games under 10.`);
    else if (short.pct - long.pct >= 10) add('stomper', 'Stomper', 'Wins fast or not at all. Strong starts, but long games slip away.',
      `${Math.round(short.pct)}% win rate in games under 10 minutes, ${Math.round(long.pct)}% in games over 15.`);
  }

  // Momentum: the game after a win vs the game after a loss, same session.
  const afterWin = [], afterLoss = [];
  for (const s of sess) for (let i = 1; i < s.length; i++) {
    if (s[i - 1].won === true) afterWin.push(s[i]);
    else if (s[i - 1].won === false) afterLoss.push(s[i]);
  }
  const aw = winPct(afterWin), al = winPct(afterLoss);
  if (aw.n >= 15 && al.n >= 15) {
    if (aw.pct - al.pct >= 12) add('momentum', 'Momentum Player', 'Wins come in runs. One victory sets up the next.',
      `${Math.round(aw.pct)}% win rate after a win, ${Math.round(al.pct)}% after a loss.`);
    else if (al.pct - aw.pct >= 12) add('comeback', 'Comeback Kid', 'Shakes off a loss and comes back stronger the next game.',
      `${Math.round(al.pct)}% win rate after a loss, ${Math.round(aw.pct)}% after a win.`);
  }

  // When.
  const hours = rows.map(r => new Date(r.match.Timestamp).getHours());
  const share = f => hours.filter(f).length / Math.max(1, hours.length);
  if (rows.length >= 20 && share(h => h >= 22 || h < 4) >= 0.4) add('nightowl', 'Night Owl', 'Does the best work after dark.', `${Math.round(share(h => h >= 22 || h < 4) * 100)}% of games between 22:00 and 04:00.`);
  else if (rows.length >= 20 && share(h => h >= 4 && h < 12) >= 0.3) add('earlybird', 'Early Bird', 'Gets the games in before most people are awake.', `${Math.round(share(h => h >= 4 && h < 12) * 100)}% of games before noon.`);

  return { styles, earned, traits, roleGames, byRole, heroes, sessions: sess, winLoss: g, lobbyGap: lg };
}

// ---------------------------------------------------------------------------
// The account vs the lobby, per role
// ---------------------------------------------------------------------------

// Per role: the lobby's average per 10 minutes for every stat, how many games
// that is, and - when the account has games in the role - its own average and
// its average percentile.
export function roleBenchmarks(rows) {
  const d = distributions();
  return ROLES.map(role => {
    const mine = rows.filter(r => r.match.DurationSeconds && roleOf(r.player) === role);
    const stats = STATS.map(stat => {
      const all = d[role][stat];
      const lobbyAvg = mean(all);
      const you = mine.length ? mean(mine.map(r => num(r.player, stat) * 600 / r.match.DurationSeconds)) : null;
      const youPct = mine.length ? mean(mine.map(r => gamePercentiles(r.player, r.match.DurationSeconds)[stat])) : null;
      return { stat, lobbyAvg, you, youPct };
    });
    return { role, lobbyGames: d[role].Elims.length, games: mine.length, stats };
  });
}
