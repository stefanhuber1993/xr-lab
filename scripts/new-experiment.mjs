#!/usr/bin/env node
// Create a new experiment from templates/starter.
//
// Usage: npm run new -- <kebab-name> [--ar|--vr] [--desc "one line"]
//
// Copies the template, names it, sets the XR mode, writes stub README.md and
// CLAUDE.md, links it into the npm workspace and makes it the active one.

import { execSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith('--'));
const mode = args.includes('--ar') ? 'ar' : 'vr';
const descIdx = args.indexOf('--desc');
const desc = descIdx >= 0 ? args[descIdx + 1] ?? '' : '';

if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) {
  console.error('usage: npm run new -- <kebab-name> [--ar|--vr] [--desc "one line"]');
  process.exit(1);
}
const dir = path.join(root, 'experiments', name);
if (existsSync(dir)) {
  console.error(`experiments/${name} already exists`);
  process.exit(1);
}

cpSync(path.join(root, 'templates', 'starter'), dir, { recursive: true });

const pkgPath = path.join(dir, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.name = name;
pkg.description = desc;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const cfgPath = path.join(dir, 'iwsdk.config.json');
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
cfg.world.xr.mode = mode;
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

const title = name.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
writeFileSync(
  path.join(dir, 'README.md'),
  `# ${title}\n\n${desc || 'TODO: one paragraph on what this experiment shows.'}\n\n` +
    `Live: https://stefanhuber1993.github.io/xr-lab/${name}/\n`,
);
writeFileSync(
  path.join(dir, 'CLAUDE.md'),
  `# ${title}\n\n` +
    `Experiment-specific notes for Claude. Lab-wide rules are in the root CLAUDE.md.\n\n` +
    `## Goal\n\n${desc || 'TODO'}\n\n` +
    `## Decisions and findings\n\n- (record what worked, what didn't, and why)\n`,
);

execSync('npm install --no-audit --no-fund', { cwd: root, stdio: 'inherit' });
execSync(`node scripts/use-experiment.mjs ${name}`, { cwd: root, stdio: 'inherit' });
console.log(`\ncreated experiments/${name} (${mode.toUpperCase()}). Start it with: npm run dev -w experiments/${name}`);
