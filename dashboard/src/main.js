// Entry point. Styles first so the theme tokens exist before anything reads
// them, then the theme, then the app - whose first render draws charts in
// whichever theme is now on <html>.
import './tokens.css';
import './style.css';
import { initTheme } from './theme.js';
import { start } from './app.js';

initTheme();
start();
