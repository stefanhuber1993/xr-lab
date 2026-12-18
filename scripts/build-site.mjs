#!/usr/bin/env node
// Build every experiment and assemble one static site for GitHub Pages:
//
//   site/index.html          gallery of all experiments
//   site/<name>/...          that experiment's `vite build` output
//
// An experiment that fails to build is reported and skipped, so one broken
// experiment never blocks deploying the others.
//
// Usage: node scripts/build-site.mjs [name ...]   (no names = all experiments)

import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const expDir = path.join(root, 'experiments');
const siteDir = path.join(root, 'site');
const only = process.argv.slice(2);

const names = readdirSync(expDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.'))
  .map((d) => d.name)
  .filter((n) => existsSync(path.join(expDir, n, 'package.json')))
  .filter((n) => only.length === 0 || only.includes(n))
  .sort();

rmSync(siteDir, { recursive: true, force: true });
mkdirSync(siteDir, { recursive: true });

const built = [];
const failed = [];

for (const name of names) {
  const dir = path.join(expDir, name);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  console.log(`\n=== ${name} ===`);
  try {
    execSync(`npm run build --workspace experiments/${name}`, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'production' },
    });
  } catch {
    failed.push(name);
    console.log(`::warning::experiment "${name}" failed to build and was skipped`);
    continue;
  }
  cpSync(path.join(dir, 'dist'), path.join(siteDir, name), { recursive: true });

  let thumb = null;
  for (const f of ['thumbnail.png', 'thumbnail.jpg', 'thumbnail.webp']) {
    if (existsSync(path.join(dir, f))) {
      cpSync(path.join(dir, f), path.join(siteDir, name, f));
      thumb = `${name}/${f}`;
      break;
    }
  }
  built.push({ name, title: titleOf(dir, name), description: pkg.description ?? '', thumb, xr: xrModeOf(dir) });
}

writeFileSync(path.join(siteDir, 'index.html'), gallery(built));
writeFileSync(path.join(siteDir, '.nojekyll'), '');

console.log(`\nsite/ ready: ${built.length} built${failed.length ? `, ${failed.length} failed (${failed.join(', ')})` : ''}`);

// ---------------------------------------------------------------------------

function titleOf(dir, name) {
  const readme = path.join(dir, 'README.md');
  if (existsSync(readme)) {
    const h1 = readFileSync(readme, 'utf8').match(/^#\s+(.+)$/m);
    if (h1 && !/^IWSDK App$/i.test(h1[1].trim())) return h1[1].trim();
  }
  return name.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function xrModeOf(dir) {
  try {
    return JSON.parse(readFileSync(path.join(dir, 'iwsdk.config.json'), 'utf8')).world?.xr?.mode ?? '';
  } catch {
    return '';
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function gallery(items) {
  const cards = items
    .map(
      (e) => `
    <a class="card" href="${esc(e.name)}/">
      <div class="thumb">${e.thumb ? `<img src="${esc(e.thumb)}" alt="" loading="lazy">` : `<span>${esc(e.title[0] ?? '?')}</span>`}</div>
      <div class="body">
        <h2>${esc(e.title)}</h2>
        <p>${esc(e.description)}</p>
        <div class="meta">${e.xr ? `<span class="tag">${esc(e.xr.toUpperCase())}</span>` : ''}<code>/${esc(e.name)}/</code></div>
      </div>
    </a>`,
    )
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>xr-lab</title>
<style>
  :root { color-scheme: dark; --bg:#0d0f12; --card:#161a20; --line:#262c35; --fg:#e8ebef; --mute:#8b94a1; --acc:#6ee7b7; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:16px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; }
  header { max-width:1100px; margin:0 auto; padding:56px 24px 24px; }
  h1 { margin:0; font-size:40px; letter-spacing:-0.02em; }
  header p { color:var(--mute); margin:8px 0 0; max-width:60ch; }
  main { max-width:1100px; margin:0 auto; padding:16px 24px 64px; display:grid; gap:20px; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); }
  .card { display:flex; flex-direction:column; background:var(--card); border:1px solid var(--line); border-radius:14px; overflow:hidden; color:inherit; text-decoration:none; transition:transform .15s, border-color .15s; }
  .card:hover, .card:focus-visible { transform:translateY(-3px); border-color:var(--acc); outline:none; }
  .thumb { aspect-ratio:16/9; background:#0a0c0f; display:grid; place-items:center; }
  .thumb img { width:100%; height:100%; object-fit:cover; }
  .thumb span { font-size:56px; font-weight:700; color:var(--line); }
  .body { padding:16px 18px 18px; display:flex; flex-direction:column; gap:8px; flex:1; }
  h2 { margin:0; font-size:19px; }
  .body p { margin:0; color:var(--mute); font-size:14.5px; flex:1; }
  .meta { display:flex; gap:10px; align-items:center; font-size:12.5px; color:var(--mute); }
  .tag { border:1px solid var(--acc); color:var(--acc); border-radius:999px; padding:1px 8px; font-weight:600; letter-spacing:.04em; }
  footer { max-width:1100px; margin:0 auto; padding:0 24px 40px; color:var(--mute); font-size:13px; }
</style>
</head>
<body>
<header>
  <h1>xr-lab</h1>
  <p>Quick WebXR experiments built with Meta's Immersive Web SDK. Open this page in the Quest browser and pick one; each asks to enter AR/VR.</p>
</header>
<main>${cards || '<p>No experiments yet.</p>'}
</main>
<footer>${items.length} experiment${items.length === 1 ? '' : 's'}</footer>
</body>
</html>
`;
}
