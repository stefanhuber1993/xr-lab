/**
 * One WebGPU device shared by every world's compute. IWSDK renders with
 * WebGL; compute runs here and results are read back (see readback.ts).
 */
let devicePromise: Promise<GPUDevice | null> | null = null;

export function getComputeDevice(): Promise<GPUDevice | null> {
  if (devicePromise) return devicePromise;
  devicePromise = (async () => {
    if (typeof navigator === 'undefined' || !navigator.gpu) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      device.lost.then((info) => console.warn('[breathe] WebGPU device lost:', info.message));
      return device;
    } catch (err) {
      console.warn('[breathe] WebGPU unavailable:', err);
      return null;
    }
  })();
  return devicePromise;
}

/** Shared WGSL helpers: a hash RNG and a spatial-hash cell index. */
export const WGSL_COMMON = /* wgsl */ `
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn u01(h: u32) -> f32 { return (f32(h >> 8u) + 0.5) / 16777216.0; }
fn hashCell(c: vec3i, mask: u32) -> u32 {
  let h = (bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u);
  return h & mask;
}
`;
