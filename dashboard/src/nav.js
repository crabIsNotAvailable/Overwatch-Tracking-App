// How views send you to each other ("click a hero, land on the Heroes tab
// with that hero picked") without importing the shell, which imports them.
// The shell registers the real implementations at start-up.

const handlers = { navigate: () => {}, markStale: () => {} };
export function registerNav(impl) { Object.assign(handlers, impl); }

// tab: 'overview' | 'heroes' | 'maps' | 'matches' | 'profile' | 'everyone'
// opts: { hero } | { map } | { matchId }
export function navigate(tab, opts = {}) { handlers.navigate(tab, opts); }
export function markStale(...tabs) { handlers.markStale(...tabs); }
