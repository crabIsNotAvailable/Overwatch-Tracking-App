// sync.mjs - moves matches between the local log (data/matches.json) and the
// Firestore database the dashboard reads and edits.
//
//   node capture/firebase/sync.mjs pull            database -> data/matches.json (only what changed)
//   node capture/firebase/sync.mjs pull --full     the same, reading every match
//   node capture/firebase/sync.mjs push <id> ...   these matches -> database
//   node capture/firebase/sync.mjs push --all      every match -> database
//
// The database is the source of truth for anything a person set in the
// dashboard; the local log is where the capture scripts read screenshots into.
// So:
//
//   - pull replaces the local log with the database's copy, so the repair
//     scripts and the name matcher start from your edits.
//   - push never overwrites a field someone set by hand. A match document
//     carries the same flags the local log does - OutcomeConfirmed,
//     DurationConfirmed, MapConfirmed, Excluded, and per player StatsConfirmed,
//     HeroConfirmed and NameConfirmed - and push keeps the database's value
//     for every flagged field. That is the rule the local Merge-MatchIntoLog
//     already follows for a re-scan, applied one level up.
//
// Every push also refreshes two small documents: meta/config (who is tracked,
// who "me" is) and meta/roster (the names the Everyone tab shows statuses for).
//
// Credentials: secrets/firebase-service-account.json, which is gitignored. It
// can write to the whole database, so it never leaves this PC.

import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const paths = {
  key: join(root, 'secrets', 'firebase-service-account.json'),
  log: join(root, 'data', 'matches.json'),
  roster: join(root, 'data', 'roster.json'),
  meta: join(root, 'data', 'dashboard-meta.json'),
  state: join(root, 'data', 'sync-state.json'),   // when the last pull was up to
};

initializeApp({ credential: cert(JSON.parse(readFileSync(paths.key, 'utf8'))) });
const db = getFirestore();
db.settings({ ignoreUndefinedProperties: true });
const matchesRef = db.collection('matches');

// PowerShell writes JSON with a byte-order mark; JSON.parse doesn't accept one.
const readJson = path => JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));

function readLog() {
  const parsed = readJson(paths.log);
  return Array.isArray(parsed) ? parsed : [parsed];
}

// Firestore hands back its own Timestamp type for server-set fields; the
// local log stores plain ISO strings.
function plain(doc) {
  const out = { ...doc };
  if (out.updatedAt && typeof out.updatedAt.toDate === 'function') out.updatedAt = out.updatedAt.toDate().toISOString();
  return out;
}

// Keep everything a person set in `remote`; take everything else from `local`.
function mergeForPush(local, remote) {
  if (!remote) return { ...local };
  const out = { ...local };
  for (const [flag, field] of [['OutcomeConfirmed', 'Outcome'], ['DurationConfirmed', 'DurationSeconds'], ['MapConfirmed', 'Map']]) {
    if (remote[flag]) { out[field] = remote[field]; out[flag] = true; }
  }
  // Leaving a match out of the stats is only ever a human decision.
  if (remote.Excluded !== undefined) out.Excluded = remote.Excluded;

  // Per-player edits carry over slot by slot - but only when the scoreboard
  // has the same number of rows, or the slots don't describe the same people.
  const lp = local.Players || [], rp = remote.Players || [];
  if (lp.length === rp.length) {
    out.Players = lp.map(p => {
      const r = rp.find(x => x.Slot === p.Slot);
      if (!r) return { ...p };
      const q = { ...p };
      const stats = [...new Set([...(p.StatsConfirmed || []), ...(r.StatsConfirmed || [])])];
      for (const s of r.StatsConfirmed || []) q[s] = r[s];
      if (stats.length) {
        q.StatsConfirmed = stats;
        q.UnreadColumns = (q.UnreadColumns || []).filter(c => !stats.includes(c));
      }
      if (r.HeroConfirmed) { q.Hero = r.Hero; q.HeroConfirmed = true; }
      if (r.NameConfirmed) { q.Name = r.Name; q.NameConfirmed = true; }
      return q;
    });
  }
  return out;
}

// A merge, not a replacement: the database's copy wins for every match it
// has, and matches only the local log has - captured while offline, or before
// the first push - are kept, to go up with the next push. A plain replace
// would have emptied the log on the very first run, against an empty database.
//
// Incremental: the free plan allows 50,000 document reads a day and a full
// pull reads every match (~600), so after the first pull only matches whose
// updatedAt is newer than the last one seen are fetched - usually none, which
// costs a single read. Every write (here and from the dashboard) sets
// updatedAt, and nothing deletes matches, so that's all that can have
// changed. A full pull still happens once a week, or with `pull --full`.
const FULL_EVERY_MS = 7 * 86400000;
const OVERLAP_MS = 5 * 60000;   // re-read a few minutes back, against clock edge cases

function readState() { try { return readJson(paths.state); } catch { return {}; } }

async function pull(forceFull = false) {
  const state = readState();
  const local = readLog();
  const incremental = !forceFull && state.since && state.fullAt && Date.now() - state.fullAt < FULL_EVERY_MS && local.length;
  const snap = incremental
    ? await matchesRef.where('updatedAt', '>', Timestamp.fromMillis(state.since - OVERLAP_MS)).get()
    : await matchesRef.get();

  let since = incremental ? state.since : 0;
  const changed = new Map();
  for (const d of snap.docs) {
    const data = d.data();
    const ms = data.updatedAt && typeof data.updatedAt.toMillis === 'function' ? data.updatedAt.toMillis() : 0;
    if (ms > since) since = ms;
    changed.set(d.id, plain(data));
  }

  let matches, localOnly = [];
  if (incremental) {
    // Changed matches replace their local copy; everything else stays.
    const byId = new Map(local.map(m => [m.Id, m]));
    for (const [id, m] of changed) byId.set(id, m);
    matches = [...byId.values()];
  } else {
    localOnly = local.filter(m => !changed.has(m.Id));
    matches = [...changed.values(), ...localOnly];
  }
  matches.sort((a, b) => new Date(a.Timestamp) - new Date(b.Timestamp));

  // Write beside the log and rename over it, so a failure halfway never
  // leaves a truncated log behind.
  const tmp = paths.log + '.tmp';
  writeFileSync(tmp, JSON.stringify(matches, null, 2), 'utf8');
  renameSync(tmp, paths.log);
  writeFileSync(paths.state, JSON.stringify({ since, fullAt: incremental ? state.fullAt : Date.now() }, null, 2), 'utf8');
  console.log(incremental
    ? `pulled ${changed.size} changed match(es) from the database (${matches.length} in the log)`
    : `pulled ${changed.size} match(es) from the database (full)` +
      (localOnly.length ? `; kept ${localOnly.length} not uploaded yet` : ''));
}

async function pushMeta(log) {
  const meta = readJson(paths.meta);
  await db.collection('meta').doc('config').set({ trackedPlayers: meta.TrackedPlayers, owner: meta.OwnerPlayer, updatedAt: FieldValue.serverTimestamp() });
  // Only the names that actually appear in a match: the full roster holds
  // aliases the dashboard never needs and would not fit one document anyway.
  const inUse = new Set(log.flatMap(m => (m.Players || []).map(p => p.Name)));
  const roster = readJson(paths.roster);
  const players = (roster.Players || []).filter(p => inUse.has(p.Name))
    .map(p => ({ Name: p.Name, Confirmed: !!p.Confirmed, Tracked: !!p.Tracked }));
  await db.collection('meta').doc('roster').set({ players, updatedAt: FieldValue.serverTimestamp() });
}

async function push(ids) {
  const log = readLog();
  const wanted = ids === 'all' ? log : log.filter(m => ids.includes(m.Id));
  const missing = ids === 'all' ? [] : ids.filter(id => !log.some(m => m.Id === id));
  if (missing.length) console.log(`not in the local log, skipped: ${missing.join(', ')}`);

  // One read of the current documents, so merging costs no extra round trips.
  const remote = new Map();
  const refs = wanted.map(m => matchesRef.doc(m.Id));
  for (let i = 0; i < refs.length; i += 300) {
    for (const snap of await db.getAll(...refs.slice(i, i + 300))) if (snap.exists) remote.set(snap.id, snap.data());
  }

  // Only matches that actually differ are written. The free tier allows
  // 20,000 writes a day, and the repair scripts push the whole log - which
  // would spend 586 writes to change, typically, a handful.
  const changes = [];
  let created = 0, updated = 0, kept = 0, same = 0;
  for (const m of wanted) {
    const r = remote.get(m.Id);
    const merged = mergeForPush(m, r);
    delete merged.updatedAt; delete merged.updatedBy;
    if (r) {
      const { updatedAt, updatedBy, ...rest } = r;
      if (canonical(rest) === canonical(merged)) { same++; continue; }
      updated++;
      if (canonical(merged) !== canonical(mergeForPush(m, null))) kept++;
    } else created++;
    changes.push(merged);
  }
  for (let i = 0; i < changes.length; i += 400) {
    const batch = db.batch();
    for (const m of changes.slice(i, i + 400)) {
      batch.set(matchesRef.doc(m.Id), { ...m, updatedAt: FieldValue.serverTimestamp(), updatedBy: 'capture' });
    }
    await batch.commit();
  }
  await pushMeta(log);
  console.log(`pushed: ${created} new, ${updated} updated, ${same} already up to date` +
    (kept ? ` (${kept} kept hand-set values from the database)` : ''));
}

// Key order differs between PowerShell's JSON and Firestore's documents, so
// compare with keys sorted, all the way down.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).filter(k => value[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'pull') await pull(args[0] === '--full');
  else if (cmd === 'push' && args[0] === '--all') await push('all');
  else if (cmd === 'push' && args.length) await push(args);
  else { console.log('usage: sync.mjs pull [--full] | push --all | push <match id> ...'); process.exit(2); }
} catch (e) {
  console.error(`sync failed: ${e.code ?? ''} ${e.message.split('\n')[0]}`);
  process.exit(1);
}
