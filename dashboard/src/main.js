// Entry point. Styles first so the theme tokens exist before anything reads
// them, then the theme, then sign-in, then the data, then the app - whose
// first render draws charts in whichever theme is now on <html>.
//
// The app is imported only after the data has loaded: it reads OW_OWNER and
// friends while the module itself is being evaluated.
import './tokens.css';
import './style.css';
import './layout.css';
import { initTheme } from './theme.js';
import { watchSignIn, signIn, signOutUser, loadIntoGlobals, loadInfo } from './db.js';

initTheme();

const gate = document.getElementById('gate');
const gateMessage = document.getElementById('gateMessage');
const signInBtn = document.getElementById('signInBtn');
let started = false;

function showGate(message) {
  document.body.classList.add('gated');
  gate.hidden = false;
  gateMessage.textContent = message;
}

signInBtn.addEventListener('click', async () => {
  signInBtn.disabled = true;
  try { await signIn(); }
  catch (e) {
    // Closing the popup is not an error worth shouting about.
    if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
      showGate(`Sign-in failed: ${e.message}`);
    }
  }
  finally { signInBtn.disabled = false; }
});
document.getElementById('signOutBtn').addEventListener('click', () => signOutUser());

watchSignIn(async user => {
  if (!user) {
    // Signing out of a running app reloads, rather than leaving stale data on
    // screen behind the gate.
    if (started) { location.reload(); return; }
    showGate('Sign in with your Google account to see the stats.');
    return;
  }
  if (started) return;
  document.getElementById('userEmail').textContent = user.email;
  showGate('Loading matches…');
  signInBtn.hidden = true;
  try {
    await loadIntoGlobals();
  } catch (e) {
    signInBtn.hidden = false;
    showGate(e.code === 'permission-denied'
      ? `${user.email} doesn't have access to these stats.`
      : e.code === 'resource-exhausted'
        ? 'The database has used up its free daily allowance and this browser has no saved copy yet. It resets at 09:00 Norwegian time (midnight Pacific).'
        : `Couldn't load the matches: ${e.message}`);
    return;
  }
  const { start } = await import('./app.js');
  started = true;
  gate.hidden = true;
  document.body.classList.remove('gated');
  start();
  // Showing the copy saved in this browser because the database couldn't be
  // reached: say so, in the header's status spot, for as long as the page is open.
  if (loadInfo.stale) {
    const el = document.getElementById('saveStatus');
    el.textContent = 'Saved copy - database unavailable, edits are off';
    el.className = 'saveStatus error';
    el.title = `The database couldn't be reached (${loadInfo.error}). Showing the matches saved in this browser.`;
  }
});
