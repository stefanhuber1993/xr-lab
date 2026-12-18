# xr-lab

Quick WebXR experiments for the Meta Quest 3, built with Meta's
[Immersive Web SDK](https://github.com/facebook/immersive-web-sdk) (IWSDK).

**Live gallery:** https://stefanhuber1993.github.io/xr-lab/ (open it in the Quest browser)

| Experiment | |
|---|---|
| [protein-dynamics](experiments/protein-dynamics/) | Pull a titin polyprotein apart with your hands; the sim runs on the GPU |

## Working on it

```bash
npm install                                    # once, at the repo root
npm run new -- my-idea --ar --desc "..."       # new experiment from the template
npm run dev -w experiments/my-idea             # dev server + emulator
git push                                       # deploys everything to GitHub Pages
```

See [CLAUDE.md](CLAUDE.md) for the layout and conventions.
