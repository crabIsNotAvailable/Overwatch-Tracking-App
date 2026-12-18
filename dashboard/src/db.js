// The database: sign-in, loading the matches, and saving edits.
//
// Every edit is written straight to Firestore - there is no "pending
// corrections" step any more. The old flow kept edits in this browser until
// they were downloaded and applied on the PC, and moving the dashboard to a
// new address once lost 200 hand-set win/loss results that way.
//
// Each edit also sets the flag the capture side honours (OutcomeConfirmed,
// StatsConfirmed, HeroConfirmed ...), so a later re-read on the PC keeps your
// value instead of overwriting it with what OCR saw. See
// capture/firebase/sync.mjs for that side of the rule.
//
// Who may edit is decided by firestore.rules, not here. This file only learns
// it the first time a save is refused, and then stops offering edits.

import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import {
  getFirestore, collection, doc, getDocs, getDoc, updateDoc, runTransaction, writeBatch, serverTimestamp,
} from 'firebase/firestore';

// Not a secret: a web app's config identifies the project, and access is
// controlled by firestore.rules.
const firebaseConfig = {
  apiKey: 'AIzaSyA_nrxZdcG9o8Qja67VG0Q1SiS8FbxS4bI',
  authDomain: 'ow-tracking-app.firebaseapp.com',
  projectId: 'ow-tracking-app',
  storageBucket: 'ow-tracking-app.firebasestorage.app',
  messagingSenderId: '387342655089',
  appId: '1:387342655089:web:36ca35cd910df0d4bb85d0',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

export function watchSignIn(callback) { return onAuthStateChanged(auth, callback); }
export function signIn() { return signInWithPopup(auth, new GoogleAuthProvider()); }
export function signOutUser() { return signOut(auth); }
export function currentEmail() { return auth.currentUser?.email ?? ''; }

// The dashboard was written against four globals the capture scripts used to
// write into data.js. Filling the same globals from the database keeps the
// rest of the app unaware of where its data comes from.
export async function loadIntoGlobals() {
  const [matchSnap, configSnap, rosterSnap] = await Promise.all([
    getDocs(collection(db, 'matches')),
    getDoc(doc(db, 'meta', 'config')),
    getDoc(doc(db, 'meta', 'roster')),
  ]);
  const config = configSnap.exists() ? configSnap.data() : {};
  window.OW_DATA = matchSnap.docs.map(d => {
    const m = d.data();
    delete m.updatedAt;
    return m;
  });
  window.OW_TRACKED_PLAYERS = config.trackedPlayers || [];
  window.OW_OWNER = config.owner || window.OW_TRACKED_PLAYERS[0] || '';
  window.OW_ROSTER = rosterSnap.exists() ? rosterSnap.data().players || [] : [];
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

let readOnly = false;
export function isReadOnly() { return readOnly; }

function stamp() { return { updatedAt: serverTimestamp(), updatedBy: currentEmail() }; }

async function guarded(write) {
  if (readOnly) throw new Error('read-only');
  try { await write(); }
  catch (e) {
    if (e.code === 'permission-denied') readOnly = true;
    throw e;
  }
}

// The flag each match-level field sets, so the PC keeps it on a re-read.
const MATCH_FLAGS = { Outcome: 'OutcomeConfirmed', DurationSeconds: 'DurationConfirmed', Map: 'MapConfirmed' };

// The change one match-level edit makes, applied to a match object - for the
// local copy, mirroring what saveMatchField writes.
export function applyMatchEdit(match, field, value) {
  match[field] = value;
  if (MATCH_FLAGS[field]) match[MATCH_FLAGS[field]] = true;
}

export function saveMatchField(matchId, field, value) {
  const update = { [field]: value, ...stamp() };
  if (MATCH_FLAGS[field]) update[MATCH_FLAGS[field]] = true;
  return guarded(() => updateDoc(doc(db, 'matches', matchId), update));
}

const STATS = ['Elims', 'Assists', 'Deaths', 'Damage', 'Healing', 'Mitigated'];

// The change one player edit makes, applied to a player object. Shared by the
// database write and the local copy, so the two can't drift apart.
export function applyPlayerEdit(player, field, value) {
  player[field] = value;
  if (STATS.includes(field)) {
    player.StatsConfirmed = [...new Set([...(player.StatsConfirmed || []), field])];
    player.UnreadColumns = (player.UnreadColumns || []).filter(c => c !== field);
  }
  if (field === 'Hero') player.HeroConfirmed = true;
  if (field === 'Name') { player.NameConfirmed = true; player.NameConfidence = 'Confirmed'; }
}

// Players are an array inside the match document, so an edit rewrites the
// array - in a transaction, so two people editing the same match at once
// can't overwrite each other's change.
export function savePlayerField(matchId, slot, field, value) {
  const ref = doc(db, 'matches', matchId);
  return guarded(() => runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`match ${matchId} is not in the database`);
    const players = snap.data().Players.map(p => ({ ...p }));
    const player = players.find(p => p.Slot === slot);
    if (!player) throw new Error(`slot ${slot} is not in match ${matchId}`);
    applyPlayerEdit(player, field, value);
    tx.update(ref, { Players: players, ...stamp() });
  }));
}

// "Everyone seen" renames a player in every match they appear in. Batches of
// 400 stay under Firestore's 500-writes-per-batch limit.
export function renamePlayerEverywhere(matches, wasCalled, name) {
  return guarded(async () => {
    const affected = matches.filter(m => m.Players.some(p => p.Name === wasCalled));
    for (let i = 0; i < affected.length; i += 400) {
      const batch = writeBatch(db);
      for (const m of affected.slice(i, i + 400)) {
        const players = m.Players.map(p => {
          if (p.Name !== wasCalled) return p;
          const q = { ...p };
          applyPlayerEdit(q, 'Name', name);
          return q;
        });
        batch.update(doc(db, 'matches', m.Id), { Players: players, ...stamp() });
      }
      await batch.commit();
    }
    return affected.length;
  });
}
