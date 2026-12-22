# xr-lab

A lab of small, quick WebXR experiments for the Meta Quest 3, built with Meta's
Immersive Web SDK (IWSDK). Each experiment is its own IWSDK app in
`experiments/<name>/`. All of them deploy together to GitHub Pages:

- Gallery: https://stefanhuber1993.github.io/xr-lab/
- One experiment: https://stefanhuber1993.github.io/xr-lab/<name>/

Generic IWSDK guidance (not specific to this lab) is imported here:

@AGENTS.md

## How we work

- **Claude builds; the user directs and tests in the headset.** Write and edit
  code directly. The user knows Python, physics and 3D maths well, and
  JavaScript/TypeScript and web/IT tooling much less. Explain briefly at the end
  of a task, and at a teachable moment earlier, in Python terms where it helps
  (e.g. "npm workspaces ≈ one shared virtualenv for several packages").
- Speed over polish. An experiment is a sketch: get it running in the emulator
  first, then iterate on what the user sees in the headset.
- Before reporting done: `npm run typecheck -w experiments/<name>`, then check
  it runs in the emulator through the IWSDK MCP tools.
- Record what you learn. Experiment-specific decisions and findings go in
  `experiments/<name>/CLAUDE.md`. Findings that help every experiment go in
  "Lab knowledge" below.

## Layout

```
experiments/<name>/   one IWSDK app each (own package.json, iwsdk.config.json, src/, public/)
  CLAUDE.md           that experiment's goal, decisions, findings
  thumbnail.png       optional, 16:9, shown in the gallery
templates/starter/    clean IWSDK starter; `npm run new` copies it
packages/             shared code, once two or more experiments need the same thing
scripts/              new-experiment, use-experiment, build-site
.claude/              IWSDK skills, path-scoped rules, settings (shared by all experiments)
```

- One npm workspace for everything: a single `npm install` at the root, one
  `node_modules/`, one lockfile. All experiments use the same IWSDK and three
  version. Don't add a package-lock.json inside an experiment.
- Always run npm from the repo root with `-w experiments/<name>`.
- An experiment must build on its own; don't import from another experiment.
  To share code, move it into `packages/<pkg>/` and depend on it. Only do that
  once a second experiment actually needs it.
- Experiment folder names are kebab-case and become the URL.

## Commands (from the repo root)

| What | Command |
|---|---|
| New experiment | `npm run new -- <name> [--ar\|--vr] --desc "one line"` |
| Point Claude's IWSDK tools at an experiment | `npm run use -- <name>` |
| Dev server + emulator | `npm run dev -w experiments/<name>` |
| Typecheck | `npm run typecheck -w experiments/<name>` |
| Build the whole site locally | `npm run build:site` (output in `site/`) |
| Preview the built site | `npm run preview:site` |
| Deploy | commit and push to `main`; GitHub Actions builds and publishes |

## IWSDK MCP tools in this repo

The `iwsdk-runtime` MCP server (emulator, screenshots, scene and ECS
inspection) needs to know which experiment's dev server to talk to. It follows
the `.active` link in the repo root, re-read on every call. Run
`npm run use -- <name>` before using those tools on an experiment. A
parallel Claude session on a different experiment can instead be started with
`XR_EXP=experiments/<name> claude`. Vite picks the next free port when two dev
servers run at once.

## Path notes

The IWSDK skills and AGENTS.md were written for a single-app repo. Their paths
(`src/`, `public/`, `iwsdk.config.json`, `npm run dev`) are relative to an
experiment folder here. Before editing an experiment's `src/`, `public/scenes/`
or `public/ui/`, read the `AGENTS.md` in that folder.

## Deploy notes

- `base: './'` in each `vite.config.ts` keeps asset paths relative. That lets
  the same build work at `/xr-lab/<name>/`. Keep it.
- An experiment that fails to build is skipped (warning in the Actions log);
  the rest still deploy.
- GitHub Pages serves HTTPS, which WebXR requires. Files must stay under 100 MB.

## Lab knowledge

Findings from earlier experiments that apply to new ones:

- **WebGPU:** IWSDK 1.2 always creates a WebGLRenderer; there is no WebGPU
  renderer option. Quest Browser supports WebGPU inside WebXR. What works:
  IWSDK renders with WebGL, and a separate WebGPU device runs compute, with
  results read back each frame (see protein-dynamics).
- **Quest 3 performance:** the GPU is the limit. Rendering alone can take most
  of it; shadows and clearcoat materials are expensive. Measure on the headset
  in a native session, not only in the emulator.
- **Foveated rendering** blurs the edges of the view. Keep the subject centred
  when judging visuals or performance.
- **Hand interaction** is what makes these experiments land. Prefer grabbing
  and touching over buttons when there is a choice.
- **WebGPU in the emulator:** the headless managed browser has WebGPU, so
  compute code can be tested without a headset (see event-horizon).
- **Test physics outside the browser:** bundle a small TS script that imports
  the sim modules with `node_modules/.bin/esbuild x.ts --bundle --platform=node`
  and run it with node. Printing statistics over 60 simulated seconds finds
  stability bugs much faster than screenshots do.
- **Emulator XR sessions:** `xr accept-session` reloads the tab, and any source
  edit (a Vite HMR reload) ends the XR session. Re-enter XR after each edit.
- **Quest over ADB:** a headset off your head falls asleep and no page loads.
  `adb shell input keyevent KEYCODE_WAKEUP` and
  `adb shell am broadcast -a com.oculus.vrpowermanager.prox_close` keep it
  awake. A Guardian or safety dialog still blocks automation until someone
  clicks it in the headset.
- **Points with custom attributes:** Three.js caps the draw count at the size of
  the `position` attribute. Size it to the full capacity, even if unused.
- **Real Dutch buildings:** `api.3dbag.nl` (LoD2.2 shapes) and PDOK's BGT API
  (water, roads, trees) are open and work with `curl`; Python's urllib gets a 403.
  See prompt-journey/tools.
