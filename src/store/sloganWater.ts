import wasmUrl from "./slogan-water/solver.wasm?url&no-inline";
import type { WaterKernel } from "./slogan-water/kernel";

export interface SloganPoint {
  x: number;
  y: number;
  q: number;
  phase: number;
}

export const clamp = (value: number, min = 0, max = 1): number =>
  Math.max(min, Math.min(max, value));
export function smooth(value: number): number {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
}

export interface WaterSolver {
  readonly kind: "Wasm" | "JS";
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly life: number;
  readonly activeCells: number;
  readonly meshRevision: number;
  forEachCell(visit: (x: number, y: number, span: number) => void): void;
  reset(): void;
  stroke(x: number, y: number, ex: number, ey: number, dt: number): void;
  step(dt: number): void;
}

interface Stroke {
  x: number;
  y: number;
  ex: number;
  ey: number;
  u: number;
  v: number;
  radius: number;
  release: number;
  time: number;
}

const columns = 14;
const rows = 9;
const tileSize = 16;
const cellSize = 7;
const tileWidth = tileSize * cellSize;
const halfWidth = (columns * tileWidth) / 2;
const halfHeight = (rows * tileWidth) / 2;
const valuesPerStroke = 9;

class PackedWater implements WaterSolver {
  x: Float32Array = new Float32Array();
  y: Float32Array = new Float32Array();
  life = 0;
  activeCells = 0;
  meshRevision = 0;
  private time = 0;
  private nextAdapt = 0;
  private speed = 0;
  private obstacle?: Stroke;
  private readonly pending: Stroke[] = [];
  private touches: Float64Array = new Float64Array();
  private mesh: Int32Array = new Int32Array();
  private input: Float64Array = new Float64Array();

  constructor(
    private readonly kernel: WaterKernel,
    readonly kind: WaterSolver["kind"],
    private readonly points: readonly SloganPoint[],
  ) {
    this.mapMemory(128);
    const data = new Float64Array(kernel.memory.buffer, kernel.pointData(), 5 * points.length);
    points.forEach(({ x, y, q, phase }, index) => {
      data.set(
        [x, y, q, Math.fround(1.65 * Math.sin(phase)), Math.fround(1.65 * Math.cos(phase))],
        5 * index,
      );
    });
    this.reset();
  }

  private mapMemory(capacity: number): void {
    const { kernel } = this;
    const offset = kernel.buffer();
    const required = offset + capacity * valuesPerStroke * Float64Array.BYTES_PER_ELEMENT;
    const extra = required - kernel.memory.buffer.byteLength;
    if (extra > 0) kernel.memory.grow(Math.ceil(extra / 65536));
    const buffer = kernel.memory.buffer;
    this.x = new Float32Array(buffer, kernel.coordX(), this.points.length);
    this.y = new Float32Array(buffer, kernel.coordY(), this.points.length);
    this.touches = new Float64Array(buffer, kernel.touches(), columns * rows);
    this.mesh = new Int32Array(buffer, kernel.mesh(), columns * rows * tileSize ** 2 * 3);
    this.input = new Float64Array(buffer, offset, capacity * valuesPerStroke);
  }

  reset(): void {
    this.time = this.nextAdapt = this.speed = this.activeCells = this.life = 0;
    this.meshRevision++;
    this.obstacle = undefined;
    this.pending.length = 0;
    this.kernel.reset();
    this.kernel.clearPoints(this.points.length);
  }

  forEachCell(visit: (x: number, y: number, span: number) => void): void {
    for (let index = 0; index < this.activeCells * 3; index += 3) {
      visit(this.mesh[index]!, this.mesh[index + 1]!, this.mesh[index + 2]!);
    }
  }

  stroke(x: number, y: number, ex: number, ey: number, dt: number): void {
    const distance = Math.hypot(ex - x, ey - y);
    if (
      distance < 0.01 ||
      Math.min(x, ex) > halfWidth ||
      Math.max(x, ex) < -halfWidth ||
      Math.min(y, ey) > halfHeight ||
      Math.max(y, ey) < -halfHeight
    )
      return;

    const target = Math.min(1950, distance / Math.max(0.001, dt));
    const previous = this.obstacle;
    const continuous =
      previous &&
      this.time - previous.time < 0.075 &&
      Math.hypot(previous.ex - x, previous.ey - y) < 48;
    this.speed = continuous
      ? this.speed + (target - this.speed) * (0.52 + 0.38 * smooth(dt / 0.016))
      : target;
    const release = smooth((this.speed - 205) / 1000);
    const radius = 27 + 13 * release;
    this.obstacle = {
      x,
      y,
      ex,
      ey,
      u: ((ex - x) * this.speed) / distance,
      v: ((ey - y) * this.speed) / distance,
      radius,
      release,
      time: this.time,
    };
    this.pending.push(this.obstacle);
    this.life = 1;

    // 沿整条指针轨迹激活网格，快速划动时也能覆盖事件之间的位置。
    const samples = Math.min(32, Math.ceil(distance / (radius * 0.47)));
    const pad = radius + cellSize * 2;
    for (let sample = 0; sample <= samples; sample++) {
      const cx = x + ((ex - x) * sample) / samples + halfWidth;
      const cy = y + ((ey - y) * sample) / samples + halfHeight;
      const left = Math.max(0, Math.floor((cx - pad) / tileWidth));
      const right = Math.min(columns - 1, Math.floor((cx + pad) / tileWidth));
      const top = Math.max(0, Math.floor((cy - pad) / tileWidth));
      const bottom = Math.min(rows - 1, Math.floor((cy + pad) / tileWidth));
      for (let row = top; row <= bottom; row++) {
        for (let column = left; column <= right; column++) {
          this.touches[row * columns + column] = this.time + 0.14;
        }
      }
    }
  }

  step(dt: number): void {
    if (!this.life) return;
    this.time += dt;
    const adapt = this.time >= this.nextAdapt || (!this.activeCells && this.pending.length > 0);
    if (adapt) this.nextAdapt = this.time + 1 / 31;
    if (this.pending.length * valuesPerStroke > this.input.length)
      this.mapMemory(this.pending.length * 2);
    for (let index = 0; index < this.pending.length; index++) {
      const { x, y, ex, ey, u, v, radius, release, time } = this.pending[index]!;
      const offset = index * valuesPerStroke;
      this.input[offset] = x;
      this.input[offset + 1] = y;
      this.input[offset + 2] = ex;
      this.input[offset + 3] = ey;
      this.input[offset + 4] = u;
      this.input[offset + 5] = v;
      this.input[offset + 6] = radius;
      this.input[offset + 7] = release;
      this.input[offset + 8] = time;
    }
    const prepare = this.nextAdapt - this.time <= dt + 1e-9;
    const result = this.kernel.field(
      this.time,
      dt,
      Number(adapt),
      this.input.byteOffset,
      this.pending.length,
      Number(prepare),
    );
    this.activeCells = result < 0 ? ~result : result;
    if (result < 0) this.meshRevision++;
    if (this.activeCells) this.pending.length = 0;
    if (!this.kernel.movePoints(dt, this.points.length) && !this.activeCells) this.life = 0;
  }
}

async function warmUp(solver: WaterSolver): Promise<number> {
  let total = 0;
  for (let index = 0; index < 14; index++) {
    await new Promise<number>(requestAnimationFrame);
    const x = -335 + index * 13;
    solver.stroke(x, -138, x + 13, -138, 1 / 120);
    const start = performance.now();
    solver.step(1 / 120);
    if (index >= 4) total += performance.now() - start;
  }
  solver.reset();
  return total;
}

export async function createSloganWater(points: readonly SloganPoint[]): Promise<WaterSolver> {
  let wasm: PackedWater | undefined;
  let wasmMs = Infinity;
  if (typeof WebAssembly === "object") {
    try {
      const response = await fetch(wasmUrl);
      if (!response.ok) throw new Error("水流模块加载失败");
      const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
      const candidate = new PackedWater(instance.exports as unknown as WaterKernel, "Wasm", points);
      wasmMs = await warmUp(candidate);
      if (wasmMs <= 20) return candidate;
      wasm = candidate;
    } catch {
      // 模块加载或执行被浏览器拦截时，继续尝试 JavaScript。
    }
  }

  try {
    const { createJavaScriptKernel } = await import("./slogan-water/kernel.generated");
    const candidate = new PackedWater(createJavaScriptKernel(), "JS", points);
    return (await warmUp(candidate)) < wasmMs ? candidate : (wasm ?? candidate);
  } catch (error) {
    if (wasm) return wasm;
    throw error;
  }
}
