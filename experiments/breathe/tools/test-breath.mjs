// Bundle the breath tests with esbuild and run them with node's test runner.
// (Like pytest for the pure-TS breath module; no browser needed.)
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const testDir = path.join(here, '..', 'src', 'breath', 'test');
const out = mkdtempSync(path.join(tmpdir(), 'breathe-tests-'));
const files = readdirSync(testDir).filter((f) => f.endsWith('.test.ts'));
const only = process.argv[2];
const entries = files.filter((f) => !only || f.includes(only)).map((f) => path.join(testDir, f));
await build({ entryPoints: entries, bundle: true, platform: 'node', format: 'esm', outdir: out, outExtension: { '.js': '.mjs' }, logLevel: 'warning' });
const outs = readdirSync(out).filter((f) => f.endsWith('.mjs')).map((f) => path.join(out, f));
const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...outs], { stdio: 'inherit' });
process.exit(r.status ?? 1);
