// TypeScript 移植自参考实现 feat/adaptive-water-slogan 的 tools/slogan-water/solver.c。
// 保留自适应四叉树有限体积、共享面通量、Jacobi 预处理共轭梯度与 movePoints 像素公式；不依赖 wasm。

export interface AdaptivePoint {
  x: number;
  y: number;
  q: number;
  driftX: number;
  driftY: number;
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

const W = 224;
const H = 144;
const N = W * H;
const C = 14;
const R = 9;
const S = 16;
const NT = C * R;
const F = 2 * N;
/** 四叉树单元按结构数组存储，热点遍历只读写紧凑整数数组。 */
interface BoxArray {
  x: Int16Array;
  y: Int16Array;
  s: Int16Array;
}
const createBoxArray = (): BoxArray => ({
  x: new Int16Array(N),
  y: new Int16Array(N),
  s: new Int16Array(N),
});
const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const smooth = (v: number): number => {
  const t = clampNum(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const abs = Math.abs;
const sqrt = Math.sqrt;
const decay = (a: number): number => {
  const t = a * a;
  const even = 665280 + t * (75600 + t * (840 + t));
  const odd = a * (332640 + t * (10080 + t * 42));
  return (even - odd) / (even + odd);
};

export class AdaptivePixelFluid {
  readonly x: Float32Array;
  readonly y: Float32Array;
  activeCells = 0;
  life = 0;
  time = 0;
  meshRevision = 0;
  private readonly points: readonly AdaptivePoint[];
  private readonly dxp: Float32Array;
  private readonly dyp: Float32Array;
  private readonly memoryPoint: Float32Array;
  private n = 0;
  private m = 0;
  private saved = 0;
  private now = 0;
  private readonly cells = createBoxArray();
  private readonly plan0 = createBoxArray();
  private readonly plan1 = createBoxArray();
  private readonly ownersA = new Int32Array(N);
  private readonly ownersB = new Int32Array(N);
  private owner: Int32Array = this.ownersA;
  private readonly active = new Uint8Array(NT);
  private readonly core = new Uint8Array(NT);
  private readonly wasActive = new Uint8Array(NT);
  private readonly awake = new Float64Array(NT);
  private readonly touch = new Float64Array(NT);
  private ob: Stroke = { x: 0, y: 0, ex: 0, ey: 0, u: 0, v: 0, radius: 27, release: 0, time: -100 };
  private readonly cx = new Float32Array(N);
  private readonly cy = new Float32Array(N);
  private readonly wake = new Float32Array(N);
  private readonly shear = new Float32Array(N);
  private readonly u = new Float32Array(N);
  private readonly v = new Float32Array(N);
  private readonly edgeX = new Float64Array(F);
  private readonly edgeY = new Float64Array(F);
  private readonly edgeSpeed = new Float64Array(F);
  private readonly edgeDist = new Float64Array(F);
  private readonly edgeAxis = new Uint8Array(F);
  private readonly edgeLen = new Int32Array(F);
  private readonly linkA = new Int32Array(F);
  private readonly linkB = new Int32Array(F);
  private readonly linkK = new Float64Array(F);
  private readonly oldSpeed = [new Float64Array(N), new Float64Array(N)];
  private readonly present = [new Uint8Array(N), new Uint8Array(N)];
  private readonly p = new Float64Array(N);
  private readonly stir = new Float64Array(N);
  private readonly ax = new Float64Array(N);
  private readonly ay = new Float64Array(N);
  private readonly sponge = new Float64Array(N);
  private readonly rhs = new Float64Array(N);
  private readonly inv = new Float64Array(N);
  private readonly ap = new Float64Array(N);
  private readonly res = new Float64Array(N);
  private readonly dir = new Float64Array(N);
  private pending: Stroke[] = [];
  private nextAdapt = 0;
  private speed = 0;
  private activeMinX = 0;
  private activeMaxX = -1;
  private activeMinY = 0;
  private activeMaxY = -1;

  constructor(points: readonly AdaptivePoint[]) {
    this.points = points;
    this.x = new Float32Array(points.length);
    this.y = new Float32Array(points.length);
    this.dxp = new Float32Array(points.length);
    this.dyp = new Float32Array(points.length);
    this.memoryPoint = new Float32Array(points.length);
    this.reset();
  }

  private resetKernel(): void {
    this.n = this.m = this.saved = 0;
    this.now = 0;
    this.ob = { x: 0, y: 0, ex: 0, ey: 0, u: 0, v: 0, radius: 27, release: 0, time: -100 };
    this.ownersA.fill(-1);
    this.ownersB.fill(-1);
    this.cx.fill(0);
    this.cy.fill(0);
    this.wake.fill(0);
    this.shear.fill(0);
    this.u.fill(0);
    this.v.fill(0);
    this.active.fill(0);
    this.core.fill(0);
    this.wasActive.fill(0);
    this.awake.fill(0);
    this.touch.fill(0);
  }

  reset(): void {
    this.resetKernel();
    this.pending = [];
    this.time = 0;
    this.nextAdapt = 0;
    this.speed = 0;
    this.activeCells = 0;
    this.life = 0;
    this.meshRevision += 1;
    for (let i = 0; i < this.points.length; i += 1) {
      const pt = this.points[i]!;
      this.x[i] = pt.x;
      this.y[i] = pt.y;
      this.dxp[i] = 0;
      this.dyp[i] = 0;
      this.memoryPoint[i] = 0;
    }
  }

  addStroke(x: number, y: number, ex: number, ey: number, dt: number): void {
    const distance = Math.hypot(ex - x, ey - y);
    if (
      distance < 0.01 ||
      Math.min(x, ex) > 784 ||
      Math.max(x, ex) < -784 ||
      Math.min(y, ey) > 504 ||
      Math.max(y, ey) < -504
    )
      return;
    const target = Math.min(1950, distance / Math.max(0.001, dt));
    const previous = this.ob;
    const continuous =
      this.time - previous.time < 0.075 && Math.hypot(previous.ex - x, previous.ey - y) < 48;
    this.speed = continuous
      ? this.speed + (target - this.speed) * (0.52 + 0.38 * smooth(dt / 0.016))
      : target;
    const release = smooth((this.speed - 205) / 1000);
    const radius = 27 + 13 * release;
    const stroke: Stroke = {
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
    this.pending.push(stroke);
    this.life = 1;
    // 按笔划半径覆盖的网格预唤醒单元，避免整场扫描。
    const samples = Math.min(32, Math.ceil(distance / (radius * 0.47)));
    const pad = radius + 14;
    for (let sample = 0; sample <= samples; sample += 1) {
      const cx = x + ((ex - x) * sample) / samples + 784;
      const cy = y + ((ey - y) * sample) / samples + 504;
      const left = Math.max(0, Math.floor((cx - pad) / 112));
      const right = Math.min(C - 1, Math.floor((cx + pad) / 112));
      const top = Math.max(0, Math.floor((cy - pad) / 112));
      const bottom = Math.min(R - 1, Math.floor((cy + pad) / 112));
      for (let row = top; row <= bottom; row += 1)
        for (let column = left; column <= right; column += 1)
          this.touch[row * C + column] = this.time + 0.14;
    }
  }

  step(dt: number): void {
    if (!this.life) return;
    this.time += dt;
    const adapt = this.time >= this.nextAdapt || (!this.activeCells && this.pending.length > 0);
    if (adapt) this.nextAdapt = this.time + 1 / 31;
    const prepare = this.nextAdapt - this.time <= dt + 1e-9;
    const result = this.field(
      this.time,
      dt,
      adapt ? 1 : 0,
      this.pending,
      this.pending.length,
      prepare ? 1 : 0,
    );
    this.activeCells = result < 0 ? ~result : result;
    if (result < 0) this.meshRevision += 1;
    if (this.activeCells) this.pending = [];
    if (!this.movePoints(dt, this.points.length) && !this.activeCells) this.life = 0;
  }

  private sample(f: Float32Array, xIn: number, yIn: number): number {
    const x = Math.min(W - 1.001, Math.max(0.001, xIn));
    const y = Math.min(H - 1.001, Math.max(0.001, yIn));
    const i = x | 0;
    const j = y | 0;
    const k = i + j * W;
    const a = x - i;
    const b = y - j;
    const topLeft = f[k]!;
    const bottomLeft = f[k + W]!;
    return (
      (topLeft + (f[k + 1]! - topLeft) * a) * (1 - b) +
      (bottomLeft + (f[k + W + 1]! - bottomLeft) * a) * b
    );
  }

  private distance(o: Stroke, x: number, y: number, half: number, moving: boolean): number {
    let a = x - o.ex;
    let b = y - o.ey;
    if (moving) {
      const dx = o.ex - o.x;
      const dy = o.ey - o.y;
      const L = dx * dx + dy * dy;
      const t = L > 0 ? clampNum(((x - o.x) * dx + (y - o.y) * dy) / L, 0, 1) : 1;
      a = x - (o.x + dx * t);
      b = y - (o.y + dy * t);
    }
    return Math.hypot(Math.max(0, abs(a) - half), Math.max(0, abs(b) - half));
  }

  private desired(x: number, y: number, s: number, st: readonly Stroke[], count: number): number {
    const X = (x + s * 0.5 - W / 2) * 7;
    const Y = (y + s * 0.5 - H / 2) * 7;
    let near = 1e9;
    for (let k = 0; k < count; k += 1) {
      const sk = st[k]!;
      if (this.now - sk.time < 0.17) near = Math.min(near, this.distance(sk, X, Y, s * 3.5, true));
    }
    if (near < this.ob.radius * 1.13) return 1;
    if (near < 105) return 2;
    if (near < 163) return 4;
    const id = this.owner[x + s / 2 + (y + s / 2) * W] ?? -1;
    const step = s >= 4 ? s / 4 : 1;
    const keep = id >= 0 && this.cells.s[id]! < s ? 0.72 : 1;
    let detail = 0;
    let speed = 0;
    for (let j = y; j < y + s; j += step)
      for (let i = x; i < x + s; i += step) {
        const k = j * W + i;
        detail = Math.max(detail, Math.max(abs(this.shear[k] ?? 0), (this.wake[k] ?? 0) * 85));
        speed = Math.max(speed, abs(this.cx[k] ?? 0) + abs(this.cy[k] ?? 0));
      }
    if (detail > 92 * keep && speed > 85) return 1;
    if (detail > 39 * keep && speed > 43) return 2;
    if (detail > 15 * keep && speed > 20) return 4;
    return speed > 18 * keep ? 8 : 16;
  }

  private divide(
    x: number,
    y: number,
    s: number,
    pos: number,
    st: readonly Stroke[],
    count: number,
  ): number {
    if (s > 1 && this.desired(x, y, s, st, count) < s) {
      const h = s / 2;
      for (let b = 0; b < 4; b += 1)
        pos = this.divide(x + (b % 2) * h, y + ((b / 2) | 0) * h, h, pos, st, count);
    } else {
      this.plan0.x[pos] = x;
      this.plan0.y[pos] = y;
      this.plan0.s[pos] = s;
      pos += 1;
    }
    return pos;
  }

  private at(map: Int32Array, x: number, y: number): number {
    return x >= 0 && x < W && y >= 0 && y < H ? (map[y * W + x] ?? -1) : -1;
  }
  private finer(B: BoxArray, id: number, s: number): boolean {
    return id >= 0 && B.s[id]! * 2 < s;
  }
  private stamp(map: Int32Array, B: BoxArray, size: number): void {
    map.fill(-1);
    const boxX = B.x;
    const boxY = B.y;
    const boxS = B.s;
    for (let i = 0; i < size; i += 1) {
      const x = boxX[i]!;
      const y = boxY[i]!;
      const s = boxS[i]!;
      for (let j = y; j < y + s; j += 1) for (let a = x; a < x + s; a += 1) map[j * W + a] = i;
    }
  }

  private snapshot(): void {
    this.present[0]!.fill(0);
    this.present[1]!.fill(0);
    for (let i = 0; i < this.m; i += 1) {
      const d = this.edgeAxis[i]!;
      const step = d ? 1 : W;
      const len = this.edgeLen[i]!;
      const start =
        Math.trunc(this.edgeX[i]! - (d ? len * 0.5 : 0)) +
        W * Math.trunc(this.edgeY[i]! - (d ? 0 : len * 0.5));
      for (let j = 0; j < len; j += 1) {
        const k = start + step * j;
        this.present[d]![k] = 1;
        this.oldSpeed[d]![k] = this.edgeSpeed[i]!;
      }
    }
    this.saved = 1;
  }

  private rebuild(B: BoxArray, size: number, map: Int32Array): void {
    if (!this.saved) this.snapshot();
    const boxX = B.x;
    const boxY = B.y;
    const boxS = B.s;
    for (let i = 0; i < size; i += 1) {
      const x = boxX[i]!;
      const y = boxY[i]!;
      const s = boxS[i]!;
      let sum = 0;
      for (let j = y; j < y + s; j += 1)
        for (let k = x; k < x + s; k += 1) {
          const q = this.owner[j * W + k] ?? -1;
          if (q >= 0) sum += this.p[q] ?? 0;
        }
      this.rhs[i] = sum / (s * s);
    }
    this.n = size;
    this.m = 0;
    this.owner = map;
    for (let i = 0; i < this.n; i += 1) {
      const x = boxX[i]!;
      const y = boxY[i]!;
      const s = boxS[i]!;
      this.cells.x[i] = x;
      this.cells.y[i] = y;
      this.cells.s[i] = s;
      this.p[i] = this.rhs[i]!;
      const h = s >> 1;
      this.sponge[i] =
        this.at(map, x - 1, y + h) < 0 ||
        this.at(map, x + s, y + h) < 0 ||
        this.at(map, x + h, y - 1) < 0 ||
        this.at(map, x + h, y + s) < 0
          ? 3.2
          : 0;
      for (let d = 0; d < 2; d += 1) {
        const line = (d ? y : x) + s;
        const step = d ? 1 : W;
        if (line >= (d ? H : W)) continue;
        for (let a = 0; a < s; ) {
          const t = (d ? x : y) + a;
          const k = d ? line * W + t : t * W + line;
          const q = map[k] ?? -1;
          let len = 1;
          while (a + len < s && (map[k + step * len] ?? -1) === q) len += 1;
          if (q >= 0) {
            let speed = 0;
            const mid = t + len * 0.5;
            for (let j = 0; j < len; j += 1) {
              const idx = k + step * j;
              speed += this.present[d]![idx]
                ? (this.oldSpeed[d]![idx] ?? 0)
                : this.sample(
                    d ? this.cy : this.cx,
                    d ? t + j : line - 0.5,
                    d ? line - 0.5 : t + j,
                  );
            }
            const j = this.m;
            this.linkA[j] = i;
            this.linkB[j] = q;
            this.linkK[j] = 0;
            this.edgeX[j] = d ? mid : line;
            this.edgeY[j] = d ? line : mid;
            this.edgeSpeed[j] = speed / len;
            this.edgeDist[j] = (s + boxS[q]!) * 0.5;
            this.edgeAxis[j] = d;
            this.edgeLen[j] = len;
            this.m += 1;
          }
          a += len;
        }
      }
    }
  }

  private layout(st: readonly Stroke[], count: number): number {
    // 仅在活跃区按速度与涡量细分，网格变化时重建相邻通量。
    for (let t = 0; t < NT; t += 1) {
      const x = (t % C) * S;
      const y = ((t / C) | 0) * S;
      let speed = 0;
      for (let j = y; j < y + S; j += 3)
        for (let i = x; i < x + S; i += 3) {
          const k = i + j * W;
          if (abs(this.shear[k] ?? 0) > 6 || (this.wake[k] ?? 0) > 0.027)
            speed = Math.max(speed, abs(this.cx[k] ?? 0) + abs(this.cy[k] ?? 0));
        }
      if (speed > (this.core[t] ? 13 : 27)) this.awake[t] = this.now + 0.2;
      this.core[t] = (this.touch[t] ?? 0) > this.now || (this.awake[t] ?? 0) > this.now ? 1 : 0;
    }
    let size = 0;
    let minColumn = C;
    let maxColumn = -1;
    let minRow = R;
    let maxRow = -1;
    for (let t = 0; t < NT; t += 1) {
      const col = t % C;
      const row = (t / C) | 0;
      let on = 0;
      for (let j = row - 1; j <= row + 1; j += 1)
        for (let i = col - 1; i <= col + 1; i += 1)
          if (i >= 0 && i < C && j >= 0 && j < R) on |= this.core[i + j * C]!;
      this.active[t] = on ? 1 : 0;
      if (on) {
        size = this.divide(col * S, row * S, S, size, st, count);
        if (col < minColumn) minColumn = col;
        if (col > maxColumn) maxColumn = col;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
      }
    }
    this.activeMinX = minColumn * S;
    this.activeMaxX = maxColumn < 0 ? this.activeMinX - 1 : (maxColumn + 1) * S;
    this.activeMinY = minRow * S;
    this.activeMaxY = maxRow < 0 ? this.activeMinY - 1 : (maxRow + 1) * S;
    const map = this.owner === this.ownersA ? this.ownersB : this.ownersA;
    let current: BoxArray = this.plan0;
    for (let pass = 0; ; pass += 1) {
      this.stamp(map, current, size);
      if (pass === 4) break;
      const out: BoxArray = current === this.plan0 ? this.plan1 : this.plan0;
      const curX = current.x;
      const curY = current.y;
      const curS = current.s;
      const outX = out.x;
      const outY = out.y;
      const outS = out.s;
      let next = 0;
      for (let i = 0; i < size; i += 1) {
        const x = curX[i]!;
        const y = curY[i]!;
        const s = curS[i]!;
        const h = s / 2;
        let split = false;
        if (s > 2)
          for (let a = 0; a < s && !split; a += 1) {
            split =
              this.finer(current, this.at(map, x - 1, y + a), s) ||
              this.finer(current, this.at(map, x + s, y + a), s) ||
              this.finer(current, this.at(map, x + a, y - 1), s) ||
              this.finer(current, this.at(map, x + a, y + s), s);
          }
        if (split) {
          for (let j = 0; j < 4; j += 1) {
            outX[next] = x + (j % 2) * h;
            outY[next] = y + ((j / 2) | 0) * h;
            outS[next] = h;
            next += 1;
          }
        } else {
          outX[next] = x;
          outY[next] = y;
          outS[next] = s;
          next += 1;
        }
      }
      if (next === size) break;
      size = next;
      current = out;
    }
    if (this.n === size) {
      let i = 0;
      while (
        i < this.n &&
        current.x[i] === this.cells.x[i] &&
        current.y[i] === this.cells.y[i] &&
        current.s[i] === this.cells.s[i]
      )
        i += 1;
      if (i === this.n) return 0;
    }
    this.rebuild(current, size, map);
    return 1;
  }

  private transport(dt: number, st: readonly Stroke[], count: number): void {
    const dx = dt / 7;
    const strength = 0.94 * (1 - smooth((this.now - this.ob.time - 0.024) / 0.14));
    for (let i = 0; i < this.n; i += 1) {
      const bx = this.cells.x[i]!;
      const by = this.cells.y[i]!;
      const bs = this.cells.s[i]!;
      const x = bx + bs * 0.5;
      const y = by + bs * 0.5;
      const direct = bs === 1 && bx > 0 && by > 0 && bx < W - 1 && by < H - 1;
      const k = by * W + bx;
      const aa = direct ? (this.cx[k] ?? 0) : this.sample(this.cx, x - 0.5, y - 0.5);
      const cc = direct ? (this.cy[k] ?? 0) : this.sample(this.cy, x - 0.5, y - 0.5);
      let q = this.sample(this.wake, x - 0.5 - dx * aa, y - 0.5 - dx * cc) * (1 - 2.1 * dt);
      for (let j = 0; j < count; j += 1) {
        const s = st[j]!;
        const dist = this.distance(s, (x - W / 2) * 7, (y - H / 2) * 7, 0, true);
        q = Math.max(q, s.release * (1 - smooth((dist - s.radius * 0.69) / (s.radius * 0.86))));
      }
      this.stir[i] = q;
    }
    for (let i = 0; i < this.m; i += 1) {
      const x = this.edgeX[i]! - 0.5;
      const y = this.edgeY[i]! - 0.5;
      const a = this.sample(this.cx, x, y);
      const b = this.sample(this.cy, x, y);
      const axis = this.edgeAxis[i]!;
      const base = axis ? b : a;
      const moved = this.sample(axis ? this.cy : this.cx, x - dx * a, y - dx * b);
      const memory = 0.73 * (1 - smooth((abs(base) * dx) / 1.75));
      const la = this.linkA[i]!;
      const lb = this.linkB[i]!;
      const drag = 1 - dt * (1.35 + ((this.sponge[la] ?? 0) + (this.sponge[lb] ?? 0)) * 0.5);
      let speed = drag * (moved + ((this.edgeSpeed[i] ?? 0) - base) * memory);
      let normal = 1;
      const iterations = count ? count : strength > 0 ? 1 : 0;
      for (let j = 0; j < iterations; j += 1) {
        const s = count ? st[j]! : this.ob;
        const dist = this.distance(
          s,
          ((this.edgeX[i] ?? 0) - W / 2) * 7,
          ((this.edgeY[i] ?? 0) - H / 2) * 7,
          0,
          count > 0,
        );
        const soft = 7 * Math.max(1.45, (this.edgeLen[i] ?? 0) * 0.83);
        const cover = strength * (1 - smooth((dist - s.radius + soft * 0.52) / soft));
        speed += ((count ? (axis ? s.v : s.u) * 0.59 : 0) - speed) * cover;
        normal = Math.min(normal, 1 - cover);
      }
      this.edgeSpeed[i] = speed;
      this.linkK[i] = ((this.edgeLen[i] ?? 0) * normal) / (this.edgeDist[i] || 1);
    }
  }

  private project(): void {
    // 共享边通量上的 Jacobi 预条件共轭梯度投影，残差足够小即停止。
    const p = this.p;
    const rhs = this.rhs;
    const inv = this.inv;
    const ap = this.ap;
    const res = this.res;
    const dir = this.dir;
    const linkA = this.linkA;
    const linkB = this.linkB;
    const linkK = this.linkK;
    const edgeSpeed = this.edgeSpeed;
    const edgeLen = this.edgeLen;
    for (let i = 0; i < this.n; i += 1) {
      p[i] = p[i]! * 0.8;
      rhs[i] = 0;
      inv[i] = 0;
      ap[i] = 0;
    }
    for (let i = 0; i < this.m; i += 1) {
      const a = linkA[i]!;
      const b = linkB[i]!;
      const k = linkK[i]!;
      const flux = edgeSpeed[i]! * edgeLen[i]!;
      rhs[a] = rhs[a]! - flux;
      rhs[b] = rhs[b]! + flux;
      inv[a] = inv[a]! + k;
      inv[b] = inv[b]! + k;
      const force = k * (p[a]! - p[b]!);
      ap[a] = ap[a]! + force;
      ap[b] = ap[b]! - force;
    }
    let error = 0;
    for (let i = 0; i < this.n; i += 1) {
      const influence = inv[i]!;
      inv[i] = influence > 0 ? 1 / influence : 0;
      const residual = rhs[i]! - ap[i]!;
      res[i] = residual;
      const direction = residual * inv[i]!;
      dir[i] = direction;
      error += residual * direction;
    }
    for (let it = 0; it < 25 && error > 1e-4; it += 1) {
      ap.fill(0, 0, this.n);
      for (let i = 0; i < this.m; i += 1) {
        const a = linkA[i]!;
        const b = linkB[i]!;
        const change = linkK[i]! * (dir[a]! - dir[b]!);
        ap[a] = ap[a]! + change;
        ap[b] = ap[b]! - change;
      }
      let curve = 0;
      for (let i = 0; i < this.n; i += 1) curve += dir[i]! * ap[i]!;
      if (curve < 1e-8) break;
      const step = error / curve;
      let next = 0;
      for (let i = 0; i < this.n; i += 1) {
        p[i] = p[i]! + step * dir[i]!;
        const residual = res[i]! - step * ap[i]!;
        res[i] = residual;
        next += residual * residual * inv[i]!;
      }
      const ratio = next / error;
      for (let i = 0; i < this.n; i += 1) dir[i] = res[i]! * inv[i]! + ratio * dir[i]!;
      error = next;
    }
    for (let i = 0; i < this.m; i += 1) {
      const a = linkA[i]!;
      const b = linkB[i]!;
      edgeSpeed[i] = edgeSpeed[i]! - (linkK[i]! * (p[b]! - p[a]!)) / (edgeLen[i]! || 1);
    }
  }

  private neighbor(x: number, y: number, i: number): number {
    const a = this.at(this.owner, x, y);
    return a < 0 ? i : a;
  }
  private reconstruct(): void {
    this.ax.fill(0, 0, this.n);
    this.ay.fill(0, 0, this.n);
    for (let i = 0; i < this.m; i += 1) {
      const a = this.linkA[i]!;
      const b = this.linkB[i]!;
      const axis = this.edgeAxis[i]!;
      const flux = (this.edgeSpeed[i] ?? 0) * (this.edgeLen[i] ?? 0);
      if (axis) {
        this.ay[a] = (this.ay[a] ?? 0) + flux;
        this.ay[b] = (this.ay[b] ?? 0) + flux;
      } else {
        this.ax[a] = (this.ax[a] ?? 0) + flux;
        this.ax[b] = (this.ax[b] ?? 0) + flux;
      }
    }
    for (let i = 0; i < this.n; i += 1) {
      const s = this.cells.s[i]!;
      this.ax[i] = (this.ax[i] ?? 0) / (2 * s);
      this.ay[i] = (this.ay[i] ?? 0) / (2 * s);
    }
    for (let t = 0; t < NT; t += 1) {
      if (this.wasActive[t] && !this.active[t]) {
        const k = (t % C) * S + ((t / C) | 0) * S * W;
        for (let y = 0; y < S; y += 1)
          for (let x = 0; x < S; x += 1) {
            const j = k + y * W + x;
            this.cx[j] = 0;
            this.cy[j] = 0;
            this.wake[j] = 0;
            this.shear[j] = 0;
            this.u[j] = 0;
            this.v[j] = 0;
          }
      }
      this.wasActive[t] = this.active[t]!;
    }
    for (let i = 0; i < this.n; i += 1) {
      const zx = this.cells.x[i]!;
      const zy = this.cells.y[i]!;
      const s = this.cells.s[i]!;
      const cellsS = this.cells.s;
      const cx = this.cx;
      const cy = this.cy;
      const shear = this.shear;
      const wake = this.wake;
      if (s === 1) {
        const k = zx + zy * W;
        const a = this.neighbor(zx - 1, zy, i);
        const b = this.neighbor(zx + 1, zy, i);
        const c = this.neighbor(zx, zy - 1, i);
        const d = this.neighbor(zx, zy + 1, i);
        cx[k] = this.ax[i] ?? 0;
        cy[k] = this.ay[i] ?? 0;
        wake[k] = this.stir[i] ?? 0;
        shear[k] =
          (((this.ay[b] ?? 0) - (this.ay[a] ?? 0)) * 2) / (cellsS[a]! + 2 + cellsS[b]!) -
          (((this.ax[d] ?? 0) - (this.ax[c] ?? 0)) * 2) / (cellsS[c]! + 2 + cellsS[d]!);
        continue;
      }
      const axI = this.ax[i] ?? 0;
      const ayI = this.ay[i] ?? 0;
      const wakeI = this.stir[i] ?? 0;
      for (let y = zy; y < zy + s; y += 1) {
        const a = this.neighbor(zx - 1, y, i);
        const b = this.neighbor(zx + s, y, i);
        const xx = cellsS[a]! + 2 * s + cellsS[b]!;
        const axA = this.ax[a] ?? 0;
        const axB = this.ax[b] ?? 0;
        const ayA = this.ay[a] ?? 0;
        const ayB = this.ay[b] ?? 0;
        const axDelta = axB - axA;
        const ayDelta = ayB - ayA;
        for (let x = zx; x < zx + s; x += 1) {
          const c = this.neighbor(x, zy - 1, i);
          const d = this.neighbor(x, zy + s, i);
          const k = y * W + x;
          const yy = cellsS[c]! + 2 * s + cellsS[d]!;
          const gx = (2 * (x - zx) + 1 - s) / xx;
          const gy = (2 * (y - zy) + 1 - s) / yy;
          cx[k] = axI + axDelta * gx + ((this.ax[d] ?? 0) - (this.ax[c] ?? 0)) * gy;
          cy[k] = ayI + ayDelta * gx + ((this.ay[d] ?? 0) - (this.ay[c] ?? 0)) * gy;
          shear[k] = (ayDelta * 2) / xx - (((this.ax[d] ?? 0) - (this.ax[c] ?? 0)) * 2) / yy;
          wake[k] = wakeI;
        }
      }
    }
    for (let t = 0; t < NT; t += 1)
      if (this.active[t]) {
        const row = ((t / C) | 0) * S;
        const col = (t % C) * S;
        for (let y = row; y < row + S; y += 1)
          for (let x = col; x < col + S; x += 1) {
            const k = x + y * W;
            this.u[k] = x ? 0.5 * ((this.cx[k] ?? 0) + (this.cx[k - 1] ?? 0)) : 0;
            this.v[k] = y ? 0.5 * ((this.cy[k] ?? 0) + (this.cy[k - W] ?? 0)) : 0;
          }
      }
  }

  private field(
    time: number,
    dt: number,
    adapt: number,
    st: Stroke[],
    count: number,
    prepare: number,
  ): number {
    this.now = time;
    if (count) this.ob = st[count - 1]!;
    const changed = adapt && this.layout(count ? st : [this.ob], count ? count : 1);
    if (this.n) {
      this.transport(dt, st, count);
      this.project();
    }
    this.saved = 0;
    if (prepare && this.n) this.snapshot();
    this.reconstruct();
    return changed ? ~this.n : this.n;
  }

  private movePoints(dt: number, count: number): number {
    // 局部流场与归位弹簧共同积分每个采样像素；完全静止时直接贴回格位。
    let changed = 0;
    const near = this.now - this.ob.time < 0.11;
    const rim = this.ob.radius + 7;
    const speed = Math.max(0.00000001, Math.hypot(this.ob.u, this.ob.v));
    const nx = this.ob.u / speed;
    const ny = this.ob.v / speed;
    const xs = this.x;
    const ys = this.y;
    const xSpeeds = this.dxp;
    const ySpeeds = this.dyp;
    const memories = this.memoryPoint;
    const hasActive = this.n !== 0;
    // 留一个格子的采样外沿，保证活跃区边界外的双线性零点与全图采样一致。
    const fluidMinX = this.activeMinX - 1.5;
    const fluidMaxX = this.activeMaxX + 1.5;
    const fluidMinY = this.activeMinY - 1.5;
    const fluidMaxY = this.activeMaxY + 1.5;
    for (let i = 0; i < count; i += 1) {
      const pt = this.points[i]!;
      let x = xs[i]!;
      let y = ys[i]!;
      const rx = pt.x - x;
      const ry = pt.y - y;
      const r2 = rx * rx + ry * ry;
      const previousMemory = memories[i]!;
      let dxSpeed = xSpeeds[i]!;
      let dySpeed = ySpeeds[i]!;
      if (!this.n && previousMemory < 0.003 && r2 < 0.001) {
        xs[i] = pt.x;
        ys[i] = pt.y;
        xSpeeds[i] = 0;
        ySpeeds[i] = 0;
        memories[i] = 0;
        continue;
      }
      changed = 1;
      const px = (x + pt.driftX) / 7 + W / 2 + (0.5 * dt * dxSpeed) / 7;
      const py = (y + pt.driftY) / 7 + H / 2 + (0.5 * dt * dySpeed) / 7;
      let sx = px;
      let sy = py;
      if (near) {
        const ox = (px - W / 2) * 7 - this.ob.ex;
        const oy = (py - H / 2) * 7 - this.ob.ey;
        const d2 = ox * ox + oy * oy;
        if (d2 < rim * rim) {
          let side = nx * oy - ny * ox;
          const blend = 1 - sqrt(d2) / rim;
          if (!side) side = pt.q - 0.5;
          const lateral = blend * blend * rim * ((side > 0 ? 1 : 0) - (side < 0 ? 1 : 0));
          const a = ox - ny * lateral;
          const b = oy + nx * lateral;
          const extend = Math.max(1, rim / Math.max(7, Math.hypot(a, b)));
          sx += (a * extend - ox) / 7;
          sy += (b * extend - oy) / 7;
        }
      }
      const insideFluid = sx >= fluidMinX && sx <= fluidMaxX && sy >= fluidMinY && sy <= fluidMaxY;
      const insideWake = px >= fluidMinX && px <= fluidMaxX && py >= fluidMinY && py <= fluidMaxY;
      const U = hasActive && insideFluid ? this.sample(this.u, sx, sy - 0.5) : 0;
      const V = hasActive && insideFluid ? this.sample(this.v, sx - 0.5, sy) : 0;
      const w = hasActive && insideWake ? this.sample(this.wake, px - 0.5, py - 0.5) : 0;
      if (!(U || V || w || previousMemory || r2 || dxSpeed || dySpeed)) continue;
      const local = Math.max(w * 1.42, Math.min(0.7, Math.hypot(U, V) / 410));
      const memory = Math.max(local, previousMemory * decay(dt * (1.39 + 0.42 * pt.q)));
      memories[i] = memory;
      const release = smooth((memory - 0.105) / 0.64);
      const restore = ((1 - release) * (3.9 + 0.55 * pt.q)) / Math.sqrt(1 + r2 / 33500);
      const drag = 1 - decay(dt / (0.019 + 0.019 * pt.q));
      dxSpeed += drag * (U + restore * rx - dxSpeed);
      dySpeed += drag * (V + restore * ry - dySpeed);
      xSpeeds[i] = dxSpeed;
      ySpeeds[i] = dySpeed;
      x += dt * dxSpeed;
      y += dt * dySpeed;
      xs[i] = x;
      ys[i] = y;
    }
    return changed;
  }
}
