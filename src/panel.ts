import {
  createSystem,
  type Entity,
  type UIKit,
  UIKitMLAsset,
  VisibilityState,
} from '@iwsdk/core';
import { Protein } from './protein/protein-component.js';
import { BODY_TEMPERATURE, CHAPTERS } from './protein/story.js';

const REFRESH_SECONDS = 0.2;
const BENCH_LINES = 6;
const T_STEP = 0.25; // thermal energy step, in units of body heat
const T_MIN = 0.75;
const T_MAX = 3.25;

/**
 * Control panel: Enter/Exit XR, Pull/Stop, Reset and Benchmark buttons that
 * write Protein fields, plus readouts refreshed from the Protein component.
 */
export class PanelSystem extends createSystem({
  proteins: { required: [Protein] },
}) {
  private texts: Record<string, UIKit.Text | null> = {};
  private benchLines: (UIKit.Text | null)[] = [];
  private clock = 0;
  private lastReport: string | null = null;
  private lastPulling: boolean | null = null;
  private lastChapter = -1;

  private protein(): Entity | undefined {
    return this.queries.proteins.entities.values().next().value;
  }

  init(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    if (panel == null) return;

    for (const id of ['val-backend', 'val-rate', 'val-force', 'val-extension', 'val-q', 'val-held', 'pull-label', 'smooth-label', 'push-label', 'val-temp',
      'story-eyebrow', 'story-title', 'story-body', 'story-task']) {
      this.texts[id] = panel.getElementById<UIKit.Text>(id);
    }
    for (let i = 0; i < BENCH_LINES; i++) {
      this.benchLines.push(panel.getElementById<UIKit.Text>(`bench-${i}`));
    }

    const onPull = () => {
      const e = this.protein();
      if (e) e.setValue(Protein, 'afmPulling', !e.getValue(Protein, 'afmPulling'));
    };
    const onReset = () => this.protein()?.setValue(Protein, 'reset', true);
    const onBench = () => this.protein()?.setValue(Protein, 'runBenchmark', true);
    const toggle = (field: 'smoothing' | 'handPush') => () => {
      const e = this.protein();
      if (e) e.setValue(Protein, field, !e.getValue(Protein, field));
    };
    const chapter = (step: number) => () => {
      const e = this.protein();
      if (!e) return;
      const c = Number(e.getValue(Protein, 'chapter') ?? 0) + step;
      e.setValue(Protein, 'chapter', Math.max(0, Math.min(CHAPTERS.length - 1, c)));
    };
    const heat = (step: number) => () => {
      const e = this.protein();
      if (!e) return;
      const x = Number(e.getValue(Protein, 'temperature') ?? BODY_TEMPERATURE) / BODY_TEMPERATURE + step;
      e.setValue(Protein, 'temperature', BODY_TEMPERATURE * Math.max(T_MIN, Math.min(T_MAX, Math.round(x / T_STEP) * T_STEP)));
    };
    const buttons: [string, () => void][] = [
      ['back-button', chapter(-1)],
      ['next-button', chapter(1)],
      ['cool-button', heat(-T_STEP)],
      ['warm-button', heat(T_STEP)],
      ['pull-button', onPull],
      ['reset-button', onReset],
      ['bench-button', onBench],
      ['smooth-button', toggle('smoothing')],
      ['push-button', toggle('handPush')],
    ];
    for (const [id, handler] of buttons) {
      const el = panel.getElementById(id);
      if (el == null) continue;
      el.name = id;
      el.addEventListener('click', handler);
      this.cleanupFuncs.push(() => el.removeEventListener('click', handler));
    }

    const xrButton = panel.getElementById('xr-button');
    const exitButton = panel.getElementById('exit-button');
    if (xrButton == null || exitButton == null) return;
    if (!this.world.xrEnabled) {
      xrButton.setProperties({ display: 'none' });
      exitButton.setProperties({ display: 'none' });
      return;
    }
    // A native APK has no browser to exit to; leave quitting to the system menu.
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

  update(delta: number): void {
    this.clock += delta;
    if (this.clock < REFRESH_SECONDS) return;
    this.clock = 0;
    const e = this.protein();
    if (e == null) return;

    const t = this.texts;
    const backend = e.getValue(Protein, 'activeBackend') || 'starting';
    const beads = e.getValue(Protein, 'beads') ?? 0;
    const rate = (e.getValue(Protein, 'stepsPerSecond') ?? 0).toFixed(0);
    t['val-backend']?.setProperties({
      text: `${backend === 'webgpu' ? 'GPU' : backend === 'cpu' ? 'CPU' : backend}, ${beads} beads, ${rate} steps/s`,
    });
    t['val-held']?.setProperties({ text: e.getValue(Protein, 'held') || 'Pinch or squeeze near a bead' });
    const T = Number(e.getValue(Protein, 'temperature') ?? BODY_TEMPERATURE);
    t['val-temp']?.setProperties({ text: `x${(T / BODY_TEMPERATURE).toFixed(2)} body heat` });

    const chapter = Math.max(0, Math.min(CHAPTERS.length - 1, Number(e.getValue(Protein, 'chapter') ?? 0)));
    if (chapter !== this.lastChapter) {
      this.lastChapter = chapter;
      const c = CHAPTERS[chapter];
      t['story-eyebrow']?.setProperties({ text: c.eyebrow });
      t['story-title']?.setProperties({ text: c.title });
      t['story-body']?.setProperties({ text: c.body });
      t['story-task']?.setProperties({ text: c.task });
    }
    t['val-force']?.setProperties({ text: `${(e.getValue(Protein, 'force') ?? 0).toFixed(0)} pN` });
    t['val-extension']?.setProperties({ text: `${((e.getValue(Protein, 'extension') ?? 0) / 10).toFixed(1)} nm` });
    t['val-q']?.setProperties({ text: (e.getValue(Protein, 'nativeFraction') ?? 1).toFixed(2) });

    const pulling = Boolean(e.getValue(Protein, 'afmPulling'));
    if (pulling !== this.lastPulling) {
      this.lastPulling = pulling;
      t['pull-label']?.setProperties({ text: pulling ? 'Stop AFM' : 'AFM pull' });
    }

    const smoothing = Boolean(e.getValue(Protein, 'smoothing'));
    const push = Boolean(e.getValue(Protein, 'handPush'));
    t['smooth-label']?.setProperties({ text: `Smooth: ${smoothing ? 'on' : 'off'}` });
    t['push-label']?.setProperties({ text: `Hand push: ${push ? 'on' : 'off'}` });

    const report = e.getValue(Protein, 'benchmarkReport') ?? '';
    if (report !== this.lastReport) {
      this.lastReport = report;
      const lines = report ? report.split('\n') : ['Benchmark: not run yet'];
      for (let i = 0; i < BENCH_LINES; i++) {
        this.benchLines[i]?.setProperties({ text: lines[i] ?? ' ' });
      }
    }
  }
}
