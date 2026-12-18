---
name: new-experiment
description: Start a new XR experiment in xr-lab. Use when the user asks for a new experiment, demo, sketch or idea to try in XR.
argument-hint: '<idea in a sentence>'
---

# New experiment

The user's idea is in `$ARGUMENTS`.

1. **Name and mode.** Choose a short kebab-case name (it becomes the URL). Use AR
   (passthrough) when the content should sit in the room, VR when it needs its
   own world. Ask only if the idea is genuinely ambiguous; otherwise choose and
   say which.
2. **Scaffold** from the repo root:
   `npm run new -- <name> --ar|--vr --desc "<one line for the gallery>"`.
   This copies `templates/starter`, links it into the workspace, and points
   `.active` (Claude's IWSDK tools) at it.
3. **Plan in 3–6 bullets** in `experiments/<name>/CLAUDE.md` under Goal: what
   the user sees, what they can do with their hands, and what "working" looks
   like. Remove the starter's robot, labels and chime unless they are useful.
4. **Build the smallest version that runs**, start the dev server
   (`npm run dev -w experiments/<name>`) and check it in the emulator with the
   IWSDK MCP tools. Typecheck.
5. **Write `README.md`**: a heading (the gallery title), one paragraph, and how
   to interact. When there's a good view, save a 16:9 screenshot as
   `experiments/<name>/thumbnail.png` for the gallery.
6. **Commit** with a message like `<name>: first running version`. Push only when
   the user says to deploy.
7. **Tell the user** what to try in the headset, and add a short explanation of
   anything new and non-obvious (keep it brief; they know Python and physics,
   but less about JS and web tooling).
