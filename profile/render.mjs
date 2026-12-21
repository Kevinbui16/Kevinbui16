// Draws every profile card as a light and a dark SVG in profile/cards/
// and writes README.md. Content comes from profile/config.json, numbers from
// profile/data/github.json (made by fetch.mjs). Without that file the cards
// use clearly labelled sample data.
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as fontkit from 'fontkit';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
const CARDS = path.join(DIR, 'cards');

// ---------------------------------------------------------------- palette --
// Onyx and champagne gold in the dark, ivory and bronze in the light.
// `ramp` runs from an empty square to a full one.
const THEMES = {
  light: {
    bg: '#FAF7F0', border: '#E3D8C0', text: '#1A1712', muted: '#7C725E',
    ramp: ['#EEE7D6', '#E0CFA4', '#C9AB66', '#A17C33', '#6A4F1C'],
  },
  dark: {
    bg: '#0B0B0C', border: '#2C2618', text: '#F4EFE4', muted: '#9C9482',
    ramp: ['#17150F', '#42361C', '#836B32', '#C9A45C', '#F3E2B3'],
  },
};

// ------------------------------------------------------------------ input --
const config = JSON.parse(await readFile(path.join(DIR, 'config.json'), 'utf8'));
checkConfig(config);

const dataFile = path.join(DIR, 'data', 'github.json');
const data = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : sampleData();

// s5 / s7: Cormorant Garamond for titles and names. m: JetBrains Mono for data.
const FONT_DEFS = {
  s5: ['KS', 500, 'cormorant-garamond-latin-500-normal.woff2'],
  s7: ['KS', 700, 'cormorant-garamond-latin-700-normal.woff2'],
  m: ['KM', 400, 'jetbrains-mono-latin-400-normal.woff2'],
};
const FONT_FILES = {}, FONTS = {};
for (const [key, [, , file]] of Object.entries(FONT_DEFS)) {
  FONT_FILES[key] = await readFile(path.join(DIR, 'fonts', file));
  FONTS[key] = fontkit.create(FONT_FILES[key]);
}

function checkConfig(c) {
  const fail = (m) => { throw new Error(`profile/config.json: ${m}`); };
  if (!c.username) fail('"username" is missing');
  const letters = (c.shortName || '').replace(/[^A-Za-z0-9]/g, '');
  if (!letters.length || letters.length > 8) fail('"shortName" needs 1 to 8 letters');
  if (!Array.isArray(c.stack) || c.stack.length > 16) fail('"stack" holds at most 16 tools');
  if (!Array.isArray(c.projects) || c.projects.length !== 4) fail('"projects" needs exactly 4 entries');
  if (!Array.isArray(c.about) || !c.about.length) fail('"about" needs at least one line');
}

// ------------------------------------------------------------ sample data --
function sampleData() {
  let seed = 20240917;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 364 - end.getUTCDay());
  const weeks = [];
  let total = 0;
  for (let d = new Date(start), week = []; d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const r = rnd();
    const busy = Math.sin(d.getTime() / 864e5 / 23) > -0.3;
    const count = !busy || r < 0.35 ? 0 : Math.ceil(rnd() * rnd() * 14);
    total += count;
    week.push({ date: d.toISOString().slice(0, 10), count, level: count === 0 ? 0 : Math.min(4, Math.ceil(count / 3)) });
    if (d.getUTCDay() === 6 || d.getTime() === end.getTime()) { weeks.push(week); week = []; }
  }
  return {
    sample: true, followers: null, repos: 12, stars: 60, commits: 420, prs: 18, issues: 7,
    languages: [
      { name: 'Python', size: 52 }, { name: 'Jupyter Notebook', size: 24 },
      { name: 'HTML', size: 12 }, { name: 'TypeScript', size: 8 }, { name: 'C#', size: 4 },
    ],
    calendar: { total, weeks },
  };
}

// ---------------------------------------------------------------- helpers --
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n2 = (v) => +v.toFixed(2);
const fmt = (v) => Number(v).toLocaleString('en-US');
const measure = (str, size, font = 'm', ls = 0) =>
  (FONTS[font].layout(String(str)).advanceWidth / FONTS[font].unitsPerEm) * size + ls * String(str).length;

function wrap(text, maxWidth, size, font) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const cur = lines[lines.length - 1];
    const next = cur ? `${cur} ${word}` : word;
    if (!cur || measure(next, size, font) <= maxWidth) lines[lines.length - 1] = next;
    else lines.push(word);
  }
  return lines;
}

function fit(str, maxWidth, size, font, ls = 0) {
  let s = String(str);
  if (measure(s, size, font, ls) <= maxWidth) return s;
  while (s.length > 1 && measure(s + '…', size, font, ls) > maxWidth) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}

function iconPath(slug) {
  const clean = String(slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!clean) return null;
  return simpleIcons['si' + clean[0].toUpperCase() + clean.slice(1)]?.path ?? null;
}

const fontCache = new Map();
async function fontFace(key, chars) {
  const text = [...chars].sort().join('');
  if (!text.trim()) return '';
  const id = key + text;
  if (!fontCache.has(id)) {
    const buf = await subsetFont(FONT_FILES[key], text, { targetFormat: 'woff2' });
    fontCache.set(id, buf.toString('base64'));
  }
  const [family, weight] = FONT_DEFS[key];
  return `@font-face{font-family:${family};font-weight:${weight};src:url(data:font/woff2;base64,${fontCache.get(id)}) format("woff2")}`;
}

// One card = one self-contained SVG: embedded font subsets, CSS keyframes, no scripts.
class Card {
  constructor(w, h, theme, label) {
    Object.assign(this, { w, h, t: THEMES[theme], label });
    this.chars = { s5: new Set(), s7: new Set(), m: new Set() };
    this.body = [];
    this.css = [];
  }

  add(s) { this.body.push(s); return this; }

  rect(x, y, w, h, { rx = 0, cls = '', fill, stroke, sw = 1 } = {}) {
    const a = [`x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}"`];
    if (rx) a.push(`rx="${rx}"`);
    if (cls) a.push(`class="${cls}"`);
    if (fill) a.push(`fill="${fill}"`);
    if (stroke) a.push(`stroke="${stroke}" stroke-width="${sw}"`);
    return this.add(`<rect ${a.join(' ')}/>`);
  }

  text(x, y, str, { size = 14, font = 'm', cls = 'tx', anchor = 'start', ls = 0 } = {}) {
    for (const ch of String(str)) this.chars[font].add(ch);
    const a = anchor === 'start' ? '' : ` text-anchor="${anchor}"`;
    const l = ls ? ` letter-spacing="${ls}"` : '';
    return this.add(`<text x="${n2(x)}" y="${n2(y)}" font-size="${size}"${a}${l} class="${font} ${cls}">${esc(str)}</text>`);
  }

  icon(slug, x, y, size, cls = 'tx') {
    const d = iconPath(slug);
    if (!d) return false;
    this.add(`<path class="${cls}" transform="translate(${n2(x)} ${n2(y)}) scale(${n2(size / 24)})" d="${d}"/>`);
    return true;
  }

  // Card heading: serif title, a quiet caption on the right, a hairline under both.
  title(title, caption = '') {
    this.text(40, 58, title, { font: 's7', size: 31 });
    if (caption) this.text(this.w - 40, 55, caption, { size: 12.5, cls: 'mu', anchor: 'end', ls: 1.2 });
    return this.add(`<path d="M40 76.5H${this.w - 40}" stroke="${this.t.ramp[2]}" stroke-width="1" opacity="0.7"/>`);
  }

  // Classes `${p}0` … `${p}${steps-1}`: each one appears a little later than the
  // one before, everything holds, then everything clears together and it loops.
  stagger(p, steps, { dur = 12, from = 0, to = 30, end = 88, hidden = 'opacity:0', shown = 'opacity:1', box = false } = {}) {
    for (let k = 0; k < steps; k++) {
      const a = n2(from + ((to - from) * k) / Math.max(1, steps - 1));
      const start = a === 0 ? '0%' : `0%,${a}%`;
      this.css.push(
        `@keyframes ${p}${k}{${start}{${hidden}}${n2(a + 3)}%,${end}%{${shown}}${end + 5}%,100%{${hidden}}}` +
        `.${p}${k}{animation:${p}${k} ${dur}s ease-out infinite${box ? ';transform-box:fill-box;transform-origin:center' : ''}}`,
      );
    }
    return (ratio) => `${p}${Math.min(steps - 1, Math.max(0, Math.round(ratio * (steps - 1))))}`;
  }

  async svg() {
    const { w, h, t } = this;
    const fonts = (await Promise.all(Object.keys(FONT_DEFS).map((k) => fontFace(k, this.chars[k])))).join('');
    const style =
      fonts +
      `.s5{font-family:KS,"Cormorant Garamond",Georgia,"Times New Roman",serif;font-weight:500}` +
      `.s7{font-family:KS,"Cormorant Garamond",Georgia,"Times New Roman",serif;font-weight:700}` +
      `.m{font-family:KM,"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}` +
      `.tx{fill:${t.text}}.mu{fill:${t.muted}}.ac{fill:${t.ramp[3]}}.hi{fill:${t.ramp[4]}}.bg{fill:${t.bg}}` +
      t.ramp.map((c, i) => `.f${i}{fill:${c}}`).join('') +
      this.css.join('') +
      `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(this.label)}">` +
      `<title>${esc(this.label)}</title><style>${style}</style>` +
      `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="6" fill="${t.bg}" stroke="${t.border}"/>` +
      `<rect x="8.5" y="8.5" width="${w - 17}" height="${h - 17}" rx="2" fill="none" stroke="${t.ramp[2]}" stroke-width="1" opacity="0.35"/>` +
      this.body.join('') +
      `</svg>\n`
    );
  }
}

// ------------------------------------------------------------- pixel font --
const GLYPHS = {
  A: '01110100011000111111100011000110001', B: '11110100011000111110100011000111110',
  C: '01110100011000010000100001000101110', D: '11110100011000110001100011000111110',
  E: '11111100001000011110100001000011111', F: '11111100001000011110100001000010000',
  G: '01110100011000010111100011000101111', H: '10001100011000111111100011000110001',
  I: '11111001000010000100001000010011111', J: '00111000100001000010000101001001100',
  K: '10001100101010011000101001001010001', L: '10000100001000010000100001000011111',
  M: '10001110111010110101100011000110001', N: '10001110011010110011100011000110001',
  O: '01110100011000110001100011000101110', P: '11110100011000111110100001000010000',
  Q: '01110100011000110001101011001001101', R: '11110100011000111110101001001010001',
  S: '01111100001000001110000010000111110', T: '11111001000010000100001000010000100',
  U: '10001100011000110001100011000101110', V: '10001100011000110001100010101000100',
  W: '10001100011000110101101011101110001', X: '10001100010101000100010101000110001',
  Y: '10001100010101000100001000010000100', Z: '11111000010001000100010001000011111',
  0: '01110100011001110101110011000101110', 1: '00100011000010000100001000010001110',
  2: '01110100010000100010001000100011111', 3: '11110000010000101110000010000111110',
  4: '00010001100101010010111110001000010', 5: '11111100001111000001000011000101110',
  6: '00110010001000011110100011000101110', 7: '11111000010001000100010000100001000',
  8: '01110100011000101110100011000101110', 9: '01110100011000101111000010001001100',
  '-': '00000000000000011111000000000000000', '.': '00000000000000000000000000000000100',
  _: '00000000000000000000000000000011111',
};

// Returns 7 rows of 0/1 for the whole word, one blank column between letters.
function pixelWord(word) {
  const rows = Array.from({ length: 7 }, () => []);
  [...word.toUpperCase()].forEach((ch, i) => {
    if (i) rows.forEach((r) => r.push(0));
    if (ch === ' ') { rows.forEach((r) => r.push(0, 0)); return; }
    const g = GLYPHS[ch] || GLYPHS['-'];
    for (let y = 0; y < 7; y++) for (let x = 0; x < 5; x++) rows[y].push(+g[y * 5 + x]);
  });
  return rows;
}

// ----------------------------------------------------------------- avatar --
// 40x40 brightness levels (0 dark … 4 bright) from profile/avatar.jpg.
async function avatarLevels() {
  // profile/emblem.png (artwork, light on black) wins over a photo if both exist.
  const emblem = path.join(DIR, 'emblem.png');
  const file = [emblem, ...['avatar.jpg', 'avatar.jpeg', 'avatar.png'].map((f) => path.join(DIR, f))].find(existsSync);
  const N = 40;
  if (!file) {
    // No photo yet: a simple head-and-shoulders silhouette.
    const flat = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => {
      const head = Math.hypot(x - 19.5, y - 14) < 8.2;
      const body = Math.hypot((x - 19.5) / 1.25, y - 41) < 14.5;
      const d = Math.hypot(x - 19.5, y - 19.5);
      return head || body ? ((x + y) % 3 === 0 ? 3 : 4) : d < 19.5 ? ((x * 7 + y * 3) % 5 === 0 ? 2 : 1) : 0;
    }));
    flat.placeholder = true;
    return flat;
  }
  const raw = await sharp(file).rotate().resize(N, N, { fit: 'cover', position: 'attention' })
    .greyscale().normalise().raw().toBuffer();
  const levels = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) =>
    Math.min(4, Math.floor((raw[y * N + x] / 256) ** 0.9 * 5))));
  // Artwork keeps its shades in light mode (the figure goes deep bronze on ivory);
  // only photos are inverted.
  levels.placeholder = file === emblem;
  return levels;
}

// ------------------------------------------------------------------ cards --
async function header(theme, levels) {
  const roleLine = config.company ? `${config.role}, ${config.company}` : config.role;
  const c = new Card(1280, 440, theme, `${config.shortName}: ${roleLine}, ${config.location}`);
  const st = c.stagger('q', 40, { dur: 14, to: 34 });
  const isLight = theme === 'light';

  // Photo as a 40x40 mosaic; dark pixels take the deep shade in light mode and
  // the faint shade in dark mode, so the picture reads the same in both.
  const N = 40, pitch = 8.6, x0 = 48, y0 = 48;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const lv = isLight && !levels.placeholder ? 4 - levels[y][x] : levels[y][x];
      c.rect(x0 + x * pitch, y0 + y * pitch, 6.8, 6.8, { rx: 1, cls: `f${lv} ${st((x + y) / (2 * N - 2))}` });
    }
  }

  // Name in a 5x7 pixel font, set like inlaid studs.
  const rows = pixelWord(config.shortName);
  const cols = rows[0].length;
  const left = 460, room = 772;
  const p = Math.min(17, Math.floor(room / cols));
  const top = 84;
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < cols; x++) {
      // Lit studs are full squares; the unlit ones shrink to faint dots so the letters read cleanly.
      if (rows[y][x]) c.rect(left + x * p, top + y * p, p - 3, p - 3, { rx: 1.5, cls: `f3 ${st(0.25 + (0.75 * x) / cols)}` });
      else c.rect(left + x * p + (p - 3) / 2 - 1.5, top + y * p + (p - 3) / 2 - 1.5, 3, 3, { rx: 0.5, cls: `f1 ${st((0.3 * x) / cols)}` });
    }
  }

  const ty = top + 7 * p + 66;
  const late = c.stagger('t', 3, { dur: 14, from: 36, to: 44 });
  c.add(`<g class="${late(0)}">`);
  c.text(left - 2, ty, fit(roleLine, room, 40, 's7'), { font: 's7', size: 40 });
  c.add(`</g><g class="${late(0.5)}">`);
  c.add(`<path d="M${left} ${ty + 24.5}h64" stroke="${c.t.ramp[3]}" stroke-width="1.5"/>`);
  c.add(`</g><g class="${late(1)}">`);
  const extra = data.sample || data.followers == null ? '' : `   ${fmt(data.followers)} followers`;
  c.text(left, ty + 58, config.location, { size: 15, cls: 'mu', ls: 1.5 });
  c.text(left, ty + 84, `github.com/${config.username}${extra}`, { size: 15, cls: 'mu', ls: 1.5 });
  c.add('</g>');
  return c.svg();
}

async function about(theme) {
  const lines = config.about.slice(0, 6);
  const lh = 40, top = 122;
  const c = new Card(1280, top + lines.length * lh + 14, theme, `About ${config.username}, shown as a git log`);
  const st = c.stagger('q', lines.length + 1, { dur: 12, to: 30 });
  c.title('About', 'git log --graph --oneline');

  const size = 16, cw = size * 0.6;
  lines.forEach((line, i) => {
    const y = top + i * lh;
    const hash = createHash('sha1').update(line.message).digest('hex').slice(0, 7);
    c.add(`<g class="${st(i / Math.max(1, lines.length - 1))}">`);
    if (i < lines.length - 1) c.rect(44.5, y + 6, 1, lh - 22, { cls: 'f2' });
    c.rect(40, y - 12, 10, 10, { rx: 1.5, cls: i === 0 ? 'f4' : 'f3' });
    let x = 70;
    c.text(x, y, hash, { size, cls: 'ac' });
    x += 9 * cw;
    if (i === 0) {
      c.text(x, y, '(HEAD -> main)', { size, cls: 'hi' });
      x += 16 * cw;
    }
    c.text(x, y, fit(line.message, 1280 - 40 - 120 - x, size, 'm'), { size });
    if (line.date) c.text(1240, y, line.date, { size: 13.5, cls: 'mu', anchor: 'end', ls: 1 });
    c.add('</g>');
  });
  return c.svg();
}

async function stack(theme) {
  const tools = config.stack;
  const per = 8, gap = 12, tw = (1280 - 80 - gap * (per - 1)) / per, th = 112, top = 102;
  const rowsN = Math.ceil(tools.length / per);
  const c = new Card(1280, top + rowsN * th + (rowsN - 1) * gap + 42, theme, `Toolkit: ${tools.map((t) => t.name).join(', ')}`);
  const st = c.stagger('q', Math.max(2, tools.length), {
    dur: 12, to: 40, box: true, hidden: 'opacity:0;transform:scaleX(0)', shown: 'opacity:1;transform:scaleX(1)',
  });
  c.title('Toolkit', `${tools.length} tools`);

  tools.forEach((tool, i) => {
    const x = 40 + (i % per) * (tw + gap);
    const y = top + Math.floor(i / per) * (th + gap);
    c.add(`<g class="${st(i / Math.max(1, tools.length - 1))}">`);
    c.rect(x + 0.5, y + 0.5, tw - 1, th - 1, { rx: 3, cls: 'f0', stroke: c.t.border });
    if (!c.icon(tool.icon || tool.name, x + tw / 2 - 17, y + 24, 34, 'ac')) {
      c.rect(x + tw / 2 - 17, y + 24, 34, 34, { rx: 3, cls: 'f3' });
      c.text(x + tw / 2, y + 47, tool.name.slice(0, 2).toUpperCase(), { size: 15, anchor: 'middle', cls: 'bg' });
    }
    c.text(x + tw / 2, y + 88, fit(tool.name, tw - 10, 12.5, 'm', 0.4), { size: 12.5, anchor: 'middle', ls: 0.4 });
    c.add('</g>');
  });
  return c.svg();
}

async function stats(theme) {
  const c = new Card(630, 392, theme, `GitHub numbers for ${config.username}`);
  const metrics = [
    ['commits / yr', data.commits], ['pull requests', data.prs], ['issues', data.issues], ['stars', data.stars], ['repos', data.repos],
  ];
  c.title('In numbers', data.sample ? 'Sample data' : 'log scale');

  const MAX = 10, bw = 62, bh = 13, pitch = 18, base = 336;
  const peak = Math.max(10, ...metrics.map((m) => m[1]));
  const st = c.stagger('q', MAX + 1, { dur: 11, to: 30, box: true, hidden: 'opacity:0;transform:translateY(-8px)', shown: 'opacity:1;transform:translateY(0)' });
  const colW = (630 - 80) / metrics.length;

  metrics.forEach(([name, value], i) => {
    const cx = 40 + colW * i + colW / 2;
    const blocks = value > 0 ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(peak + 1)) * MAX)) : 0;
    for (let b = 0; b < MAX; b++) c.rect(cx - bw / 2, base - (b + 1) * pitch, bw, bh, { rx: 1.5, cls: 'f0' });
    for (let b = 0; b < blocks; b++) {
      const lv = Math.min(4, 1 + Math.floor((b / MAX) * 4));
      c.rect(cx - bw / 2, base - (b + 1) * pitch, bw, bh, { rx: 1.5, cls: `f${lv} ${st(b / MAX)}` });
    }
    c.add(`<g class="${st(Math.min(1, (blocks + 1) / MAX))}">`);
    c.text(cx, base - blocks * pitch - 12, fmt(value), { font: 's7', size: 27, anchor: 'middle' });
    c.add('</g>');
    c.text(cx, base + 24, name, { size: 11.5, cls: 'mu', anchor: 'middle', ls: 0.5 });
  });
  return c.svg();
}

function languageShares() {
  const total = data.languages.reduce((s, l) => s + l.size, 0);
  if (!total) return [];
  const sorted = [...data.languages].sort((a, b) => b.size - a.size);
  const top = sorted.slice(0, 4).map((l) => ({ name: l.name, pct: (l.size / total) * 100 }));
  const rest = sorted.slice(4).reduce((s, l) => s + l.size, 0);
  if (rest > 0) top.push({ name: 'Other', pct: (rest / total) * 100 });
  // Largest-remainder rounding so the squares add up to exactly 100.
  top.forEach((l) => { l.cells = Math.floor(l.pct); });
  let left = 100 - top.reduce((s, l) => s + l.cells, 0);
  [...top].sort((a, b) => (b.pct % 1) - (a.pct % 1)).forEach((l) => { if (left-- > 0) l.cells++; });
  return top;
}

async function languages(theme) {
  const shares = languageShares();
  const c = new Card(630, 392, theme, `Languages: ${shares.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', ') || 'no data yet'}`);
  c.title('Languages', data.sample ? 'Sample data' : '1 square = 1%');

  const st = c.stagger('q', 25, { dur: 13, to: 36 });
  const order = [];
  shares.forEach((l, i) => { for (let k = 0; k < l.cells; k++) order.push(4 - i); });
  const pitch = 25, x0 = 40, y0 = 106;
  for (let i = 0; i < 100; i++) {
    const lv = Math.max(0, order[i] ?? 0);
    c.rect(x0 + (i % 10) * pitch, y0 + Math.floor(i / 10) * pitch, 20, 20, { rx: 1.5, cls: `f${lv} ${st(i / 99)}` });
  }
  const lx = 330;
  shares.forEach((l, i) => {
    const y = y0 + 24 + i * 50;
    c.rect(lx, y - 14, 14, 14, { rx: 1.5, cls: `f${4 - i}`, stroke: i === 4 ? c.t.border : undefined });
    c.text(lx + 28, y, fit(l.name, 170, 23, 's7'), { font: 's7', size: 23 });
    c.text(590, y - 1, `${l.pct.toFixed(1)}%`, { size: 14, cls: 'mu', anchor: 'end' });
  });
  if (!shares.length) c.text(lx, y0 + 24, 'No public code yet', { size: 14, cls: 'mu' });
  return c.svg();
}

function streaks() {
  const days = data.calendar.weeks.flat();
  let best = { len: 0, start: null, end: null };
  let run = 0, runStart = null;
  for (const d of days) {
    if (d.count > 0) {
      if (!run) runStart = d.date;
      run++;
      if (run > best.len) best = { len: run, start: runStart, end: d.date };
    } else run = 0;
  }
  // Today may still be empty; the current streak then ends yesterday.
  let i = days.length - 1, current = 0;
  if (i >= 0 && days[i].count === 0) i--;
  for (; i >= 0 && days[i].count > 0; i--) current++;
  return { best, current };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;

// A pixel dragon that works through the calendar: it sweeps each row that has
// contributions and eats every filled square, whose crumbs drop to the floor
// under the grid and pile up. At the end of a row it swings round in a soft U
// onto the next row. Eaten squares and crumbs reset after the whole pass.
function dragon(c, { x0, y0, pitch, cell, filled, floorY }) {
  if (!filled.length) return { svg: '', eat: () => null };
  const SPEED = 150, PAD = 330, MOUTH = 22, HOLD = 3.2, BULGE = 26;
  const cx = (col) => x0 + col * pitch + cell / 2;
  const rowY = (r) => y0 + r * pitch + cell / 2;
  const rows = [...new Set(filled.map((f) => f.row))].sort((a, b) => a - b);
  const loopL = cx(Math.min(...filled.map((f) => f.col))) - 8;
  const loopR = cx(Math.max(...filled.map((f) => f.col))) + 8;

  // Path: in from the left, along each row, a soft U at the end of the row, then
  // back along the next one. `f` is how the head is turned at that point.
  const pts = [{ x: loopL - PAD, y: rowY(rows[0]), f: 'rotate(0deg) scaleX(1)' }];
  let ltr = true;
  rows.forEach((r, i) => {
    const last = i === rows.length - 1;
    const y = rowY(r), dir = ltr ? 1 : -1;
    const rowF = `rotate(0deg) scaleX(${dir})`;
    const ex = ltr ? loopR + (last ? PAD : 0) : loopL - (last ? PAD : 0);
    pts.push({ x: ex, y, f: rowF });
    if (!last) {
      // A soft U: one smooth curve out past the end of the row and back in
      // along the next one, sampled into short straight pieces.
      const g = rowY(rows[i + 1]) - y, N = 12;
      const local = [[0, 0]];
      for (let k = 1; k <= N; k++) {
        const t = k / N, u = 1 - t;
        local.push([3 * u * u * t * BULGE + 3 * u * t * t * BULGE, 3 * u * t * t * g + t * t * t * g]);
      }
      for (let k = 1; k <= N; k++) {
        const p0 = local[k - 1], p1 = local[Math.min(N, k + 1)];
        const deg = k === N ? 180 : (Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) * 180) / Math.PI;
        pts.push({
          x: n2(ex + dir * local[k][0]), y: n2(y + local[k][1]),
          f: `rotate(${n2(dir * deg)}deg) scaleX(${dir})`,
          snap: k === N ? `rotate(0deg) scaleX(${-dir})` : null,
        });
      }
    }
    ltr = !ltr;
  });
  const D = [0];
  for (let i = 1; i < pts.length; i++) D.push(D[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = D[D.length - 1];
  const travel = total / SPEED, T = n2(travel + HOLD);
  const posAt = (dist) => {
    if (dist <= 0) return { x: pts[0].x + dist, y: pts[0].y };
    for (let i = 1; i < pts.length; i++) {
      if (dist <= D[i]) {
        const f = (dist - D[i - 1]) / (D[i] - D[i - 1] || 1);
        return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f };
      }
    }
    return pts[pts.length - 1];
  };
  const pc = (time) => +((Math.min(T, Math.max(0, time)) / T) * 100).toFixed(3);

  // Each body part sits a fixed distance behind the head on the same path, so
  // the body bends round the turn exactly where the head went.
  const follow = (name, offset) => {
    const times = new Set([0, travel, T]);
    for (const d of D) if (d + offset < total) times.add((d + offset) / SPEED);
    const frames = [...times].sort((a, b) => a - b).map((time) => {
      const p = posAt(Math.min(total, time * SPEED) - offset);
      return `${pc(time)}%{transform:translate(${+p.x.toFixed(1)}px,${+p.y.toFixed(1)}px)}`;
    });
    c.css.push(`@keyframes ${name}{${[...new Set(frames)].join('')}}.${name}{animation:${name} ${T}s linear infinite}`);
  };

  const face = pts.map((p, i) => {
    const at = pc(D[i] / SPEED);
    return `${at}%{transform:${p.f}}` + (p.snap ? `${+(at + 0.002).toFixed(3)}%{transform:${p.snap}}` : '');
  });
  c.css.push(
    `@keyframes dface{${face.join('')}100%{transform:${pts[pts.length - 1].f}}}.df{animation:dface ${T}s linear infinite}` +
    `@keyframes dwig{from{transform:translateY(-2.2px)}to{transform:translateY(2.2px)}}.dw{animation:dwig .62s ease-in-out infinite alternate}` +
    `@keyframes djaw{0%,49%{transform:translateY(0)}50%,100%{transform:translateY(2.5px)}}.dj{animation:djaw .34s linear infinite}`,
  );
  // Crumbs: one fall per row (distance to the floor differs), two drift directions.
  for (const r of rows) {
    const drop = n2(floorY - (y0 + r * pitch + 5));
    c.css.push(
      `@keyframes fa${r}{0%{transform:translate(0,0)}1.9%,100%{transform:translate(-4px,${drop}px)}}` +
      `@keyframes fb${r}{0%{transform:translate(0,0)}2.2%,100%{transform:translate(5px,${n2(drop + 3)}px)}}` +
      `.fa${r}{animation:fa${r} ${T}s ease-in infinite}.fb${r}{animation:fb${r} ${T}s ease-in infinite}`,
    );
  }

  // Squares vanish when the mouth reaches them; `gate` shows that square's
  // crumbs from the same moment. Everything resets together at the end.
  const names = new Map();
  const eat = (col, row) => {
    const xc = cx(col), y = rowY(row);
    const i = pts.findIndex((p, k) => k && p.y === y && pts[k - 1].y === y && xc >= Math.min(p.x, pts[k - 1].x) && xc <= Math.max(p.x, pts[k - 1].x));
    if (i < 0) return null;
    const time = Math.max(0, (D[i - 1] + Math.abs(xc - pts[i - 1].x) - MOUTH) / SPEED);
    const p = +pc(time).toFixed(2);
    if (!names.has(p)) {
      const n = names.size, gone = pc(T - 1.5), back = pc(T - 0.5);
      names.set(p, n);
      c.css.push(
        `@keyframes e${n}{0%,${p}%{opacity:1}${n2(p + 0.15)}%,${gone}%{opacity:0}${back}%,100%{opacity:1}}.e${n}{animation:e${n} ${T}s linear infinite}` +
        `@keyframes g${n}{0%,${p}%{opacity:0}${n2(p + 0.1)}%,${gone}%{opacity:1}${n2(gone + 1)}%,100%{opacity:0}}.g${n}{opacity:0;animation:g${n} ${T}s linear infinite}`,
      );
    }
    return { cls: `e${names.get(p)}`, gate: `g${names.get(p)}`, at: n2(time) };
  };

  const bg = c.t.bg;
  const sizes = [15, 15, 15, 14, 14, 13, 12, 11, 9, 7, 5];
  const out = [`<clipPath id="cal"><rect x="11" y="${y0 - 30}" width="915" height="${7 * pitch + 52}"/></clipPath><g clip-path="url(#cal)">`];
  // Tail first so the head is painted on top.
  for (let k = sizes.length - 1; k >= 0; k--) {
    const sz = sizes[k];
    follow(`k${k}`, (k + 1) * 16.5 + 6);
    const legs = k === 1 || k === 6 ? `<rect x="-5" y="${n2(sz / 2 - 1)}" width="3.5" height="5" class="f2"/><rect x="2" y="${n2(sz / 2 - 1)}" width="3.5" height="5" class="f2"/>` : '';
    const tip = k === sizes.length - 1 ? `<path d="M0 -6 5 0 0 6 -5 0Z" class="f4"/>` : '';
    out.push(
      `<g class="k${k}"><g class="dw" style="animation-delay:-${n2(k * 0.13)}s"><g transform="scale(1.35)">${legs}` +
      (tip || `<rect x="${n2(-sz / 2)}" y="${n2(-sz / 2)}" width="${sz}" height="${sz}" rx="2.5" class="${k % 2 ? 'f3' : 'f4'}" stroke="${bg}" stroke-width="1.2"/>` +
        `<rect x="-2" y="${n2(-sz / 2 - 3)}" width="4" height="4" rx="1" class="f2"/>`) +
      `</g></g></g>`,
    );
  }
  // Head, drawn facing right; the .df wrapper turns it along the path.
  follow('kh', 0);
  out.push(
    `<g class="kh"><g class="df"><g transform="scale(1.35)">` +
    `<path d="M-5 -8-13 -17-9 -17-1 -9Z" class="tx"/><path d="M-9 -6-17 -11-14 -12-6 -7Z" class="tx"/>` +
    `<rect x="-11" y="-3" width="4" height="4" rx="1" class="f2"/><rect x="-11" y="3" width="4" height="4" rx="1" class="f2"/>` +
    `<rect x="-9" y="-9" width="17" height="17" rx="3.5" class="f4" stroke="${bg}" stroke-width="1.2"/>` +
    `<rect x="4" y="-5" width="12" height="7.5" rx="2" class="f4"/>` +
    `<g class="dj"><rect x="4" y="3.5" width="11" height="4" rx="1.5" class="f3"/></g>` +
    `<rect x="-1" y="-5.5" width="4" height="4" rx="1" fill="${bg}"/><rect x="12" y="-3.5" width="2" height="2" fill="${bg}"/>` +
    `<path d="M15 -2q7 -7 11 -1" fill="none" stroke="${c.t.ramp[3]}" stroke-width="1.4" stroke-linecap="round"/>` +
    `<path d="M14 1q8 0 10 6" fill="none" stroke="${c.t.ramp[3]}" stroke-width="1.4" stroke-linecap="round"/>` +
    `</g></g></g></g>`,
  );
  return { svg: out.join(''), eat };
}

async function streak(theme) {
  const { best, current } = streaks();
  const weeks = data.calendar.weeks.slice(-53);
  const c = new Card(1280, 318, theme,
    `${fmt(data.calendar.total)} contributions in the last year, current streak ${current} days, longest streak ${best.len} days`);
  c.title('A year of contributions', data.sample ? 'Sample data' : '');

  const pitch = 16, x0 = 46, y0 = 126, cell = 12;
  const dayRow = (d) => new Date(d.date + 'T00:00:00Z').getUTCDay();
  const filled = [];
  weeks.forEach((week, w) => week.forEach((d) => { if (d.level > 0) filled.push({ col: w, row: dayRow(d) }); }));
  const floorY = y0 + 7 * pitch + 1;
  const dr = dragon(c, { x0, y0, pitch, cell, filled, floorY });

  let lastMonth = -1, lastLabelX = -100;
  const outlines = [], crumbs = [];
  weeks.forEach((week, w) => {
    const month = +week[0].date.slice(5, 7) - 1;
    const x = x0 + w * pitch;
    if (month !== lastMonth && x - lastLabelX > 40 && w < weeks.length - 1) {
      c.text(x, y0 - 12, MONTHS[month], { size: 11.5, cls: 'mu', ls: 0.5 });
      lastLabelX = x;
    }
    lastMonth = month;
    for (const d of week) {
      const row = dayRow(d);
      const y = y0 + row * pitch;
      c.rect(x, y, cell, cell, { rx: 1.5, cls: 'f0' });
      if (d.level > 0) {
        const bite = dr.eat(w, row);
        c.rect(x, y, cell, cell, { rx: 1.5, cls: `f${d.level}${bite ? ` ${bite.cls}` : ''}` });
        if (bite) {
          // Two crumbs per square; the small offsets keep the pile from looking ruled.
          const j = (w * 7 + row * 3) % 5;
          crumbs.push(
            `<g class="${bite.gate}"><rect x="${n2(x + j)}" y="${n2(y + 5)}" width="4" height="4" rx="0.8" class="f${Math.max(2, d.level)} fa${row}" style="animation-delay:${bite.at}s"/>` +
            `<rect x="${n2(x + 8 - j)}" y="${n2(y + 5 - (j % 3))}" width="3" height="3" rx="0.8" class="f${Math.min(4, d.level + 1)} fb${row}" style="animation-delay:${n2(bite.at + 0.1)}s"/></g>`,
          );
        }
      }
      if (best.len && d.date >= best.start && d.date <= best.end) {
        outlines.push(`<rect x="${n2(x - 2)}" y="${n2(y - 2)}" width="16" height="16" rx="2.5" fill="none" stroke="${c.t.text}" stroke-width="1"/>`);
      }
    }
  });
  c.add(outlines.join(''));
  c.add(crumbs.join(''));
  c.add(dr.svg);
  const ly = y0 + 7 * pitch + 32;
  c.text(x0, ly, 'less', { size: 11.5, cls: 'mu', ls: 0.5 });
  for (let i = 0; i < 5; i++) c.rect(x0 + 40 + i * pitch, ly - 10, 12, 12, { rx: 1.5, cls: `f${i}` });
  c.text(x0 + 40 + 5 * pitch + 6, ly, 'more', { size: 11.5, cls: 'mu', ls: 0.5 });
  c.add(`<rect x="${x0 + 210}" y="${ly - 12}" width="16" height="16" rx="2.5" fill="none" stroke="${c.t.text}" stroke-width="1"/>`);
  c.text(x0 + 234, ly, 'longest streak', { size: 11.5, cls: 'mu', ls: 0.5 });

  const px = 962;
  c.rect(px - 30, 104, 1, 180, { cls: 'f2' });
  const rows = [
    [fmt(data.calendar.total), 'contributions this year', 'ac'],
    [`${current} ${current === 1 ? 'day' : 'days'}`, 'current streak', 'tx'],
    [`${best.len} ${best.len === 1 ? 'day' : 'days'}`, best.len ? `longest streak, ${shortDate(best.start)} to ${shortDate(best.end)}` : 'longest streak', 'tx'],
  ];
  rows.forEach(([big, label, cls], i) => {
    const y = 134 + i * 62;
    c.text(px, y, big, { font: 's7', size: 34, cls });
    c.text(px, y + 21, label, { size: 12, cls: 'mu', ls: 0.5 });
  });
  return c.svg();
}

async function projectsTitle(theme) {
  const c = new Card(1280, 96, theme, 'Selected work');
  c.text(40, 60, 'Selected work', { font: 's7', size: 31 });
  c.text(1240, 57, `${config.projects.length} repositories`, { size: 12.5, cls: 'mu', anchor: 'end', ls: 1.2 });
  return c.svg();
}

async function project(theme, p, index) {
  const c = new Card(630, 232, theme, `${p.name}: ${p.description}`);
  const st = c.stagger('q', 9, { dur: 10 + index, to: 22 });
  // Small inlaid cluster in the corner, different for every card.
  const seed = createHash('sha1').update(p.name).digest();
  for (let i = 0; i < 9; i++) {
    c.rect(552 + (i % 3) * 14, 36 + Math.floor(i / 3) * 14, 10, 10, { rx: 1.5, cls: `f${seed[i] % 5} ${st(i / 8)}` });
  }
  c.text(36, 62, fit(p.name, 496, 30, 's7'), { font: 's7', size: 30 });
  c.add(`<path d="M36 80.5h44" stroke="${c.t.ramp[3]}" stroke-width="1.5"/>`);
  wrap(p.description, 540, 20, 's5').slice(0, 3).forEach((line, i) => c.text(36, 114 + i * 26, line, { font: 's5', size: 20, cls: 'mu' }));

  const bits = [p.language, ...(p.tags || []).slice(0, 3)].filter(Boolean);
  let x = 36;
  const y = 200;
  bits.forEach((bit, i) => {
    if (i) {
      c.rect(x + 9, y - 7, 4, 4, { rx: 0.5, cls: 'f3' });
      x += 24;
    }
    c.text(x, y, bit, { size: 12, cls: i === 0 && p.language ? 'ac' : 'mu', ls: 0.8 });
    x += measure(bit, 12, 'm', 0.8);
  });
  return c.svg();
}

const LINKS = [
  ['instagram', 'Instagram', 'instagram'],
  ['github', 'GitHub', 'github'],
  ['linkedin', 'LinkedIn', 'linkedin'],
  ['email', 'Email', 'gmail'],
];

async function link(theme, label, slug, index) {
  const c = new Card(300, 88, theme, label);
  const st = c.stagger('q', 4, { dur: 10 + index, to: 14 });
  c.icon(slug, 34, 32, 24, 'ac');
  c.text(74, 53, label, { font: 's7', size: 27 });
  for (let i = 0; i < 4; i++) c.rect(248 + (i % 2) * 13, 31 + Math.floor(i / 2) * 13, 9, 9, { rx: 1.5, cls: `f${[1, 3, 4, 2][(i + index) % 4]} ${st(i / 3)}` });
  return c.svg();
}

async function footer(theme) {
  const c = new Card(1280, 150, theme, 'git push origin main: everything up-to-date');
  const N = 60;
  const st = c.stagger('q', N, { dur: 12, from: 8, to: 62 });
  const tail = c.stagger('e', 1, { dur: 12, from: 68, to: 68 });
  c.text(40, 50, 'git push origin main', { size: 13.5, cls: 'mu', ls: 1 });
  const pitch = (1280 - 80 + 6) / N;
  for (let i = 0; i < N; i++) {
    c.rect(40 + i * pitch, 68, pitch - 6, pitch - 6, { rx: 1.5, cls: 'f0' });
    c.rect(40 + i * pitch, 68, pitch - 6, pitch - 6, { rx: 1.5, cls: `f${1 + Math.floor((i / N) * 4)} ${st(i / (N - 1))}` });
  }
  c.add(`<g class="${tail(0)}">`);
  c.text(40, 122, 'Everything up-to-date', { font: 's7', size: 24, cls: 'ac' });
  c.add('</g>');
  c.text(1240, 120, `@${config.username}`, { size: 12.5, cls: 'mu', anchor: 'end', ls: 1.2 });
  return c.svg();
}

// ----------------------------------------------------------------- output --
await mkdir(CARDS, { recursive: true });
const written = new Set();
async function save(name, make) {
  for (const theme of ['light', 'dark']) {
    const file = `${name}-${theme}.svg`;
    await writeFile(path.join(CARDS, file), await make(theme));
    written.add(file);
  }
}

const levels = await avatarLevels();
await save('header', (t) => header(t, levels));
await save('about', about);
await save('stack', stack);
await save('stats', stats);
await save('languages', languages);
await save('streak', streak);
await save('projects', projectsTitle);
for (const [i, p] of config.projects.entries()) await save(`project-${i + 1}`, (t) => project(t, p, i));
const links = LINKS.filter(([key]) => config.links?.[key]);
for (const [i, [key, label, slug]] of links.entries()) await save(`link-${key}`, (t) => link(t, label, slug, i));
await save('footer', footer);

for (const f of await readdir(CARDS)) if (f.endsWith('.svg') && !written.has(f)) await rm(path.join(CARDS, f));

// ----------------------------------------------------------------- README --
const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
const { best, current } = streaks();
const href = (key) => (key === 'email' ? `mailto:${config.links.email}` : config.links[key]);
const shares = languageShares();
const roleLine = config.company ? `${config.role}, ${config.company}` : config.role;

const readme = `<!-- Generated by profile/render.mjs. Edit profile/config.json instead of this file. -->

${pic('header', `${config.shortName}, ${roleLine}, ${config.location}`, '100%')}

${pic('about', `About me as a git log: ${config.about.map((a) => a.message).join('; ')}`, '100%')}

${pic('stack', `Toolkit: ${config.stack.map((s) => s.name).join(', ')}`, '100%')}

<p>
${pic('stats', data.sample ? 'GitHub numbers (sample data until the workflow runs)' : `GitHub numbers: ${fmt(data.commits)} commits this year, ${fmt(data.prs)} pull requests, ${fmt(data.issues)} issues, ${fmt(data.stars)} stars, ${fmt(data.repos)} repositories`, '49%')}
${pic('languages', data.sample ? 'Languages (sample data until the workflow runs)' : `Languages: ${shares.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', ')}`, '49%')}
</p>

${pic('streak', data.sample ? 'Contribution calendar (sample data until the workflow runs)' : `${fmt(data.calendar.total)} contributions in the last year, current streak ${current} days, longest streak ${best.len} days`, '100%')}

${pic('projects', 'Selected work', '100%')}

<p>
${config.projects.map((p, i) => `<a href="${esc(p.url)}">${pic(`project-${i + 1}`, `${p.name}: ${p.description}`, '49%')}</a>`).join('\n')}
</p>

<p align="center">
${links.map(([key, label]) => `<a href="${esc(href(key))}">${pic(`link-${key}`, label, '23%')}</a>`).join('\n')}
</p>

${pic('footer', 'git push origin main: everything up-to-date', '100%')}
`;
await writeFile(path.join(ROOT, 'README.md'), readme);

console.log(`Rendered ${written.size} cards${data.sample ? ' with SAMPLE data (run fetch.mjs with GITHUB_TOKEN for real numbers)' : ''}.`);
