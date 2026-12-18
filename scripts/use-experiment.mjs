#!/usr/bin/env node
// Point the `.active` link at one experiment. Claude's IWSDK MCP tools
// (emulator, screenshots, scene and ECS inspection) talk to the dev server of
// whatever experiment `.active` points at, re-checked on every call.
//
// Usage: npm run use -- <name>      (no name: show the current one)

import { existsSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const link = path.join(root, '.active');
const name = process.argv[2];

if (!name) {
  console.log(existsSync(link) ? `active: ${readlinkSync(link)}` : 'no active experiment (run: npm run use -- <name>)');
  process.exit(0);
}
const target = path.join('experiments', name);
if (!existsSync(path.join(root, target, 'package.json'))) {
  console.error(`no experiment at ${target}`);
  process.exit(1);
}
rmSync(link, { force: true });
symlinkSync(target, link);
console.log(`active: ${target}`);
