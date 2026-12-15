/** Read mono float frames before IPC transfers the buffer. No samples retained. */
export class AudioLevel {
  private start = 0;
  private lastFrame?: number;
  private lastSound?: number;
  private value = 0;
  private audibleFrames = 0;
  reset(now = Date.now()) {
    this.start = now;
    this.lastFrame = this.lastSound = undefined;
    this.value = this.audibleFrames = 0;
  }
  push(buffer: ArrayBuffer, now = Date.now()) {
    const data = new Float32Array(buffer);
    if (!data.length) return;
    let energy = 0;
    for (const x of data) energy += x * x;
    const db = 10 * Math.log10(Math.max(1e-10, energy / data.length));
    this.lastFrame = now;
    this.value = Math.max(0, Math.min(100, Math.round((db + 60) * 2)));
    if (db > -50) {
      this.lastSound = now;
      this.audibleFrames++;
    }
  }
  read(now = Date.now()) {
    const gap = now - (this.lastFrame ?? this.start);
    const silence = now - (this.lastSound ?? this.start);
    const status: 'noFrames' | 'quiet' | 'received' | 'waiting' =
      gap > 3000 ? 'noFrames' : silence > 15000 ? 'quiet' :
      this.lastSound !== undefined && silence < 1300 ? 'received' : 'waiting';
    const result: 'noAudio' | 'signal' | 'silence' = this.lastFrame === undefined || gap > 3000 ? 'noAudio' :
      this.audibleFrames >= 3 ? 'signal' : 'silence';
    return { value: gap > 450 ? 0 : this.value, status, result } as const;
  }
}
