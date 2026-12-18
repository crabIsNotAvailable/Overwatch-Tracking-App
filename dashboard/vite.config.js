import { defineConfig } from 'vite';
import { createReadStream, statSync } from 'node:fs';
import { resolve, normalize, extname, sep } from 'node:path';

// Match screenshots live in <repo>/screenshots, outside the dashboard, and the
// detail pane asks for them as ../screenshots/<file> (which resolves to
// /screenshots/<file> from the page). They are not copied into public/ or the
// build - there are hundreds of them and how they reach a hosted copy is a
// separate decision - so dev and preview serve them straight from disk.
const SCREENSHOT_DIR = resolve(import.meta.dirname, '../screenshots');
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function serveScreenshots(req, res, next) {
  if (!req.url || !req.url.startsWith('/screenshots/')) return next();
  const name = decodeURIComponent(req.url.slice('/screenshots/'.length).split('?')[0]);
  const file = normalize(resolve(SCREENSHOT_DIR, name));
  // Refuse anything that climbs out of the folder (../../ in the name).
  if (!file.startsWith(SCREENSHOT_DIR + sep)) { res.statusCode = 403; return res.end(); }
  try {
    if (!statSync(file).isFile()) return next();
  } catch { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] || 'application/octet-stream');
  createReadStream(file).pipe(res);
}

const screenshots = {
  name: 'ow-screenshots',
  configureServer(server) { server.middlewares.use(serveScreenshots); },
  configurePreviewServer(server) { server.middlewares.use(serveScreenshots); },
};

export default defineConfig({
  // Relative asset paths, so a build works from any sub-path it is hosted at.
  base: './',
  plugins: [screenshots],
});
