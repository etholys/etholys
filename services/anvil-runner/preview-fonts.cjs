// next/font/google offline for preview builds (the preview network has no internet).
// Loaded through NEXT_FONT_GOOGLE_MOCKED_RESPONSES: next asks mock[url] for the CSS of each font.
// Real CSS + woff2 files are cached on the host by scripts/anvil-preview-fonts.sh under
// /data/preview-fonts/<sha256(url)[:16]>.css; otherwise a fallback @font-face keeps the build going
// (the browser then uses the metric-matched fallback font).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.ANVIL_PREVIEW_FONTS_DIR || '/data/preview-fonts';

function fontKey(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
}

function fallbackCss(url) {
  const u = new URL(url);
  const out = [];
  for (const fam of u.searchParams.getAll('family')) {
    const [name, axes = ''] = fam.split(':');
    const family = name.replace(/\+/g, ' ');
    const italic = /ital/.test(axes);
    const wght = (axes.match(/@(?:[\d.]+,)?([\d.]+(?:\.\.[\d.]+)?)/) || [])[1] || '400';
    const weight = wght.replace('..', ' ');
    for (const style of italic ? ['normal', 'italic'] : ['normal']) {
      out.push(
        `@font-face {\n  font-family: '${family}';\n  font-style: ${style};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url(https://fonts.gstatic.com/anvil-offline/${encodeURIComponent(family)}-${style}.woff2) format('woff2');\n}`,
      );
    }
  }
  return out.join('\n');
}

function cssFor(url) {
  try {
    return fs.readFileSync(path.join(DIR, `${fontKey(url)}.css`), 'utf8');
  } catch {
    try {
      fs.mkdirSync(DIR, { recursive: true });
      const list = path.join(DIR, 'missing.txt');
      const cur = fs.existsSync(list) ? fs.readFileSync(list, 'utf8') : '';
      if (!cur.split('\n').includes(url)) fs.appendFileSync(list, `${url}\n`);
    } catch {
      /* read-only */
    }
    return fallbackCss(url);
  }
}

module.exports = new Proxy(
  { fontKey, fallbackCss },
  {
    get(target, prop) {
      if (typeof prop === 'string' && prop.startsWith('https://fonts.googleapis.com/')) return cssFor(prop);
      return target[prop];
    },
  },
);
