/**
 * Control panel wiring: scene / run / reset / recenter buttons, −/+ rows that
 * step MembraneSim fields, live read-outs, and the Enter-XR / Exit buttons.
 */
import { createSystem, UIKit, UIKitMLAsset, VisibilityState, type Entity } from '@iwsdk/core';
import { MembraneSim } from './mem/membrane-component.js';

type NumField = 'temperature' | 'kTilt' | 'kSplay' | 'zeta' | 'c0' | 'stepsPerFrame';

const ROWS: { field: NumField; step: number; min: number; max: number; digits: number; log?: boolean }[] = [
  { field: 'temperature', step: 0.01, min: 0, max: 0.6, digits: 2 },
  { field: 'kTilt', step: 2, min: 0, max: 50, digits: 0 },
  { field: 'kSplay', step: 0.25, min: 0, max: 3, digits: 2 },
  { field: 'zeta', step: 0.5, min: 0.5, max: 12, digits: 1 },
  { field: 'c0', step: 0.02, min: 0, max: 0.4, digits: 2 },
  { field: 'stepsPerFrame', step: 2, min: 1, max: 60, digits: 0 },
];

export class PanelSystem extends createSystem({ sims: { required: [MembraneSim] } }) {
  private values = new Map<NumField, UIKit.Text>();
  private shown = new Map<string, string>();
  private stats: Record<'energy' | 'sim' | 'hands', UIKit.Text | null> = { energy: null, sim: null, hands: null };
  private runLabel: UIKit.Text | null = null;
  private tick = 0;

  private forEachSim(fn: (e: Entity) => void): void {
    for (const e of this.queries.sims.entities) fn(e);
  }

  private bump(field: 'resetCount' | 'recenterCount'): void {
    this.forEachSim((e) => e.setValue(MembraneSim, field, ((e.getValue(MembraneSim, field) as number) ?? 0) + 1));
  }

  init(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('control-panel');
    if (!panel) return;
    const wire = (id: string, fn: () => void) => {
      const btn = panel.getElementById(id);
      if (!btn) {
        console.warn(`[panel] missing #${id}`);
        return;
      }
      btn.name = id;
      btn.addEventListener('click', fn);
      this.cleanupFuncs.push(() => btn.removeEventListener('click', fn));
    };

    for (const scene of ['patch', 'assembly', 'sheet'] as const) {
      wire(`btn-scene-${scene}`, () =>
        this.forEachSim((e) => {
          e.setValue(MembraneSim, 'scene', scene);
          e.setValue(MembraneSim, 'resetCount', (e.getValue(MembraneSim, 'resetCount') as number) + 1);
        }),
      );
    }
    wire('btn-run', () => this.forEachSim((e) => e.setValue(MembraneSim, 'running', !(e.getValue(MembraneSim, 'running') as boolean))));
    wire('btn-reset', () => this.bump('resetCount'));
    wire('btn-recenter', () => this.bump('recenterCount'));
    this.runLabel = panel.getElementById<UIKit.Text>('lbl-run') ?? null;

    for (const row of ROWS) {
      const val = panel.getElementById<UIKit.Text>(`val-${row.field}`);
      if (val) this.values.set(row.field, val);
      const change = (sign: number) => () =>
        this.forEachSim((e) => {
          const v = (e.getValue(MembraneSim, row.field) as number) + sign * row.step;
          const r = Math.round(Math.min(row.max, Math.max(row.min, v)) * 1000) / 1000;
          e.setValue(MembraneSim, row.field, r);
        });
      wire(`btn-${row.field}-dec`, change(-1));
      wire(`btn-${row.field}-inc`, change(+1));
    }
    this.stats.energy = panel.getElementById<UIKit.Text>('stat-energy') ?? null;
    this.stats.sim = panel.getElementById<UIKit.Text>('stat-sim') ?? null;
    this.stats.hands = panel.getElementById<UIKit.Text>('stat-hands') ?? null;

    const xrButton = panel.getElementById('xr-button');
    const exitButton = panel.getElementById('exit-button');
    if (xrButton == null || exitButton == null) return;
    if (!this.world.xrEnabled) {
      xrButton.setProperties({ display: 'none' });
      exitButton.setProperties({ display: 'none' });
      return;
    }
    const canExit = !navigator.userAgent.includes('IWERNative');
    const launchXR = () => this.world.launchXR();
    const exitXR = () => this.world.exitXR();
    xrButton.addEventListener('click', launchXR);
    exitButton.addEventListener('click', exitXR);
    this.cleanupFuncs.push(
      () => xrButton.removeEventListener('click', launchXR),
      () => exitButton.removeEventListener('click', exitXR),
      this.world.visibilityState.subscribe((visibilityState) => {
        const is2D = visibilityState === VisibilityState.NonImmersive;
        xrButton.setProperties({ display: is2D ? 'flex' : 'none' });
        exitButton.setProperties({ display: canExit && !is2D ? 'flex' : 'none' });
      }),
    );
  }

  private set(el: UIKit.Text | null | undefined, key: string, text: string): void {
    if (!el || this.shown.get(key) === text) return;
    this.shown.set(key, text);
    el.setProperties({ text });
  }

  update(): void {
    if (++this.tick % 10) return;
    this.forEachSim((e) => {
      for (const row of ROWS) {
        const v = e.getValue(MembraneSim, row.field) as number;
        this.set(this.values.get(row.field), row.field, v.toFixed(row.digits));
      }
      this.set(this.runLabel, 'run', (e.getValue(MembraneSim, 'running') as boolean) ? 'Pause' : 'Play');
      const f = (k: 'statPE' | 'statIso' | 'statTilt' | 'statSplay') => (e.getValue(MembraneSim, k) as number).toFixed(2);
      this.set(this.stats.energy, 'energy', `PE/bead ${f('statPE')}  =  vdW ${f('statIso')} + tilt ${f('statTilt')} + splay ${f('statSplay')}`);
      const n = e.getValue(MembraneSim, 'statN') as number;
      const rate = (e.getValue(MembraneSim, 'statSimRate') as number).toFixed(1);
      const kt = (e.getValue(MembraneSim, 'statKT') as number).toFixed(3);
      const fps = (e.getValue(MembraneSim, 'statFps') as number).toFixed(0);
      const ms = (e.getValue(MembraneSim, 'statStepMs') as number).toFixed(1);
      this.set(this.stats.sim, 'sim', `${n} beads (${e.getValue(MembraneSim, 'statBackend') as string})  |  ${rate} tau/s  |  kT_kin ${kt}  |  ${fps} fps  |  MD ${ms} ms`);
      this.set(this.stats.hands, 'hands', `${e.getValue(MembraneSim, 'statHands') as string}  grabbed ${e.getValue(MembraneSim, 'statGrabbed') as string}`);
    });
  }
}
