/**
 * URL parameters (like argparse for the page):
 *   ?mode=xr|seated|desktop      default xr; desktop = no headset, flat view
 *   ?breath=sensor|pacer|synth|replay:<name>
 *   ?world=<index or id>         start at this world (skips calibration)
 *   ?worldMin=<minutes>          world length (default 4)
 *   ?debug=1                     HUD + breath plot on
 *   ?rec=0                       don't record the session
 */
export type Mode = 'xr' | 'seated' | 'desktop';

export interface Config {
  mode: Mode;
  breath: 'sensor' | 'pacer' | 'synth' | 'replay';
  replayName: string;
  startWorld: string | null;
  worldSeconds: number;
  debug: boolean;
  record: boolean;
}

export function readConfig(): Config {
  const q = new URLSearchParams(location.search);
  const mode = (q.get('mode') as Mode) || 'xr';
  const b = q.get('breath') || (mode === 'desktop' ? 'synth' : 'sensor');
  const [breath, replayName = ''] = b.split(':');
  return {
    mode,
    breath: (['sensor', 'pacer', 'synth', 'replay'].includes(breath) ? breath : 'sensor') as Config['breath'],
    replayName,
    startWorld: q.get('world'),
    worldSeconds: 60 * Number(q.get('worldMin') || 4),
    debug: q.get('debug') === '1',
    record: q.get('rec') !== '0',
  };
}
