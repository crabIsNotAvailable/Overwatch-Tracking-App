// Light / dark theme selection.
//
// The colours live in tokens.css under [data-theme="light"] and
// [data-theme="dark"]; this module only decides which one is on <html>,
// remembers an explicit choice, and announces a switch so the charts - which
// can't see CSS - can redraw. The first apply happens in an inline script in
// index.html, before the stylesheet paints, so a dark-mode reader never sees
// a flash of the light page; it uses the same key and the same rule as here.

export const THEME_KEY = 'owTheme.v1';
const THEMES = ['light', 'dark'];
const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

// null means the reader has never chosen, so the OS setting decides - and
// keeps deciding if they flip it while the page is open.
function savedChoice() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return THEMES.includes(value) ? value : null;
  } catch (e) { return null; }
}

function systemTheme() {
  return media && media.matches ? 'dark' : 'light';
}

export function currentTheme() {
  return document.documentElement.dataset.theme;
}

function labelButton(theme) {
  const button = document.getElementById('themeToggle');
  if (!button) return;
  const next = theme === 'dark' ? 'light' : 'dark';
  button.setAttribute('aria-label', `Switch to ${next} theme`);
  button.title = `Switch to ${next} theme`;
}

function apply(theme) {
  document.documentElement.dataset.theme = theme;
  labelButton(theme);
  window.dispatchEvent(new CustomEvent('owthemechange', { detail: theme }));
}

export function setTheme(theme) {
  if (!THEMES.includes(theme)) return;
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* still switches, just not remembered */ }
  apply(theme);
}

// Called once at start-up. Re-asserts the theme in case the inline script was
// blocked, labels the toggle, and follows the OS until the reader picks one.
export function initTheme() {
  const theme = savedChoice() || systemTheme();
  document.documentElement.dataset.theme = theme;
  labelButton(theme);
  document.getElementById('themeToggle')?.addEventListener('click', () => {
    setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  });
  media?.addEventListener?.('change', () => { if (!savedChoice()) apply(systemTheme()); });
}
