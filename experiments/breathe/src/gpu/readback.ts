/**
 * Double-buffered GPU -> CPU readback that never stalls the frame.
 *
 * Each frame: `encode(encoder, src)` copies the state into a free staging
 * buffer (returns false if both are still in flight: the caller then skips
 * physics this frame), submit, then `begin()` starts the async map. When it
 * resolves, `latest` holds the bytes and `version` increments. Rendering
 * always uses the newest completed copy: 1-2 frames of latency, no waiting.
 */
export class ReadbackRing {
  readonly latest: ArrayBuffer;
  version = 0;
  /** Submit -> data available, ms (the "sim + readback" round trip). */
  lastMs = 0;
  private readonly bufs: GPUBuffer[] = [];
  private readonly busy: boolean[] = [];
  private pending = -1;
  private submitted = 0;
  private disposed = false;

  constructor(private readonly device: GPUDevice, readonly bytes: number, ring = 2) {
    this.latest = new ArrayBuffer(bytes);
    for (let i = 0; i < ring; i++) {
      this.bufs.push(device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
      this.busy.push(false);
    }
  }

  get free(): boolean {
    return this.busy.includes(false);
  }

  encode(encoder: GPUCommandEncoder, src: GPUBuffer, srcOffset = 0): boolean {
    const slot = this.busy.indexOf(false);
    if (slot < 0 || this.disposed) return false;
    encoder.copyBufferToBuffer(src, srcOffset, this.bufs[slot], 0, this.bytes);
    this.busy[slot] = true;
    this.pending = slot;
    return true;
  }

  /** Call right after queue.submit(). */
  begin(): void {
    const slot = this.pending;
    if (slot < 0) return;
    this.pending = -1;
    const buf = this.bufs[slot];
    const t0 = performance.now();
    this.submitted = t0;
    buf.mapAsync(GPUMapMode.READ).then(
      () => {
        if (this.disposed) return;
        new Uint8Array(this.latest).set(new Uint8Array(buf.getMappedRange()));
        buf.unmap();
        this.busy[slot] = false;
        this.lastMs = performance.now() - t0;
        this.version++;
      },
      () => {
        this.busy[slot] = false;
      },
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const b of this.bufs) b.destroy();
  }
}
