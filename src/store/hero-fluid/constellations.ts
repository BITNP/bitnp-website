import { clamp, createSeededRandom, smoothstep } from "./types";

export type LinkPhase = "in" | "hold" | "out";

export interface ConstellationConfig {
  minGap: number;
  maxGap: number;
  maxDegree: number;
  maxEdges: number;
  attemptsPerTick: number;
  generationInterval: number;
  createChance: number;
}

export interface ConstellationLinkSnapshot {
  a: number;
  b: number;
  distance: number;
  opacity: number;
  phase: LinkPhase;
}

interface ConstellationLink {
  a: number;
  b: number;
  phase: LinkPhase;
  age: number;
  phaseDuration: number;
  opacity: number;
  baseOpacity: number;
  holdDuration: number;
  outDuration: number;
}

const GRID_KEY_OFFSET = 128;
const GRID_KEY_STRIDE = 1024;

export const createConstellationConfig = (
  viewportWidth: number,
  viewportHeight: number,
  attemptsPerTick: number,
  lowQuality: boolean,
): ConstellationConfig => {
  const shortSide = Math.min(viewportWidth, viewportHeight);

  return {
    minGap: clamp(shortSide * 0.032, 20, 34),
    maxGap: clamp(shortSide * 0.125, 72, 118),
    maxDegree: lowQuality ? 2 : 3,
    maxEdges: Math.max(48, Math.round(viewportWidth * viewportHeight * 0.00019)),
    attemptsPerTick: Math.max(8, attemptsPerTick),
    generationInterval: lowQuality ? 0.16 : 0.12,
    createChance: 0.42,
  };
};

/** 稀疏连线只在粒子散开到一定程度后显形；归位越接近字形，亮度越先归零。 */
export const getLinkGlobalVisibility = (morph: number): number => {
  return smoothstep(0.28, 0.62, morph);
};

/**
 * 星座不是聚类刚体：粒子保持各自的流体/锚点运动，这里只管理邻居之间的临时连线。
 * 每一条边都有间距带、连接度上限和独立的生灭寿命。
 */
export class ConstellationField {
  private readonly random: () => number;
  private readonly links = new Map<number, ConstellationLink>();
  private readonly buckets = new Map<number, number[]>();
  private readonly candidates: number[] = [];
  private config: ConstellationConfig;
  private degree: Uint8Array;
  private count: number;
  private width: number;
  private height: number;
  private generationTimer = 0;
  private generationIdle = true;
  private lastX: Float64Array = new Float64Array(0);
  private lastY: Float64Array = new Float64Array(0);

  constructor(
    count: number,
    viewportWidth: number,
    viewportHeight: number,
    config: ConstellationConfig,
    seed = 0x0c0a57e1,
  ) {
    this.count = count;
    this.width = viewportWidth;
    this.height = viewportHeight;
    this.config = config;
    this.random = createSeededRandom(seed);
    this.degree = new Uint8Array(count);
  }

  get activeCount(): number {
    return this.links.size;
  }

  reseed(
    count: number,
    viewportWidth: number,
    viewportHeight: number,
    config: ConstellationConfig,
  ): void {
    this.count = count;
    this.width = viewportWidth;
    this.height = viewportHeight;
    this.config = config;
    this.degree = new Uint8Array(count);
    this.links.clear();
    this.buckets.clear();
    this.generationTimer = 0;
    this.generationIdle = true;
  }

  private pairKey(a: number, b: number): number {
    return (a < b ? a : b) * this.count + (a < b ? b : a);
  }

  private beginFadeOut(link: ConstellationLink): void {
    if (link.phase === "out") {
      return;
    }

    link.phase = "out";
    link.age = 0;
    link.phaseDuration = 0.26 + this.random() * 0.18;
    link.outDuration = link.phaseDuration;
  }

  update(
    positionsX: Float64Array,
    positionsY: Float64Array,
    dt: number,
    morph: number,
    allowCreation: boolean,
  ): void {
    const safeDt = clamp(dt, 0, 0.05);
    const config = this.config;
    const minBreak = config.minGap * 0.84;
    const maxBreak = config.maxGap * 1.06;
    const globalVisibility = getLinkGlobalVisibility(morph);
    this.lastX = positionsX;
    this.lastY = positionsY;

    for (const [key, link] of this.links) {
      link.age += safeDt;
      const ax = positionsX[link.a] ?? 0;
      const ay = positionsY[link.a] ?? 0;
      const bx = positionsX[link.b] ?? 0;
      const by = positionsY[link.b] ?? 0;
      const distance = Math.hypot(bx - ax, by - ay);
      const insideBand = distance >= minBreak && distance <= maxBreak;

      if ((link.phase === "in" || link.phase === "hold") && (!insideBand || !allowCreation)) {
        this.beginFadeOut(link);
      }

      const bandFade =
        smoothstep(config.minGap * 0.86, config.minGap * 1.16, distance) *
        (1 - smoothstep(config.maxGap * 0.88, config.maxGap * 1.04, distance));

      if (link.phase === "in") {
        link.opacity = link.baseOpacity * smoothstep(0, link.phaseDuration, link.age) * bandFade;

        if (link.age >= link.phaseDuration) {
          link.phase = "hold";
          link.age = 0;
        }
      } else if (link.phase === "hold") {
        link.opacity = link.baseOpacity * bandFade;

        if (link.age >= link.holdDuration) {
          this.beginFadeOut(link);
        }
      } else {
        link.opacity =
          link.baseOpacity * (1 - smoothstep(0, link.outDuration, link.age)) * bandFade;

        if (link.age >= link.phaseDuration) {
          this.links.delete(key);
          this.degree[link.a] = Math.max(0, (this.degree[link.a] ?? 0) - 1);
          this.degree[link.b] = Math.max(0, (this.degree[link.b] ?? 0) - 1);
          continue;
        }
      }

      // 不可见时不再保留共享的透明度缓存；写顶点时再统一乘全局显隐。
      if (globalVisibility <= 0) {
        link.opacity = 0;
      }
    }

    if (!allowCreation || globalVisibility < 0.42) {
      this.generationTimer = 0;
      this.generationIdle = true;
      return;
    }

    // 第一次允许连线的当帧就生成一小批，让星座与像素缩小同步显形。
    if (this.generationIdle) {
      this.generationIdle = false;
      this.generateLinks(positionsX, positionsY);
    }

    this.generationTimer += safeDt;
    let rounds = 0;

    while (this.generationTimer >= config.generationInterval && rounds < 3) {
      this.generationTimer -= config.generationInterval;
      this.generateLinks(positionsX, positionsY);
      rounds += 1;
    }
  }

  private bucketKey(gridX: number, gridY: number): number {
    return (gridX + GRID_KEY_OFFSET) * GRID_KEY_STRIDE + (gridY + GRID_KEY_OFFSET);
  }

  private rebuildBuckets(positionsX: Float64Array, positionsY: Float64Array): void {
    this.buckets.clear();
    const cellSize = this.config.maxGap;

    for (let index = 0; index < this.count; index += 1) {
      const x = positionsX[index] ?? 0;
      const y = positionsY[index] ?? 0;
      const gridX = Math.floor((x + this.width / 2) / cellSize);
      const gridY = Math.floor((y + this.height / 2) / cellSize);
      const key = this.bucketKey(gridX, gridY);
      const bucket = this.buckets.get(key);

      if (bucket) {
        bucket.push(index);
      } else {
        this.buckets.set(key, [index]);
      }
    }
  }

  private generateLinks(positionsX: Float64Array, positionsY: Float64Array): void {
    if (this.count < 2 || this.links.size >= this.config.maxEdges) {
      return;
    }

    this.rebuildBuckets(positionsX, positionsY);
    const config = this.config;
    const minCreate = config.minGap * 1.06;
    const maxCreate = config.maxGap * 0.96;
    const maxCreateSquared = maxCreate * maxCreate;
    const cellSize = config.maxGap;

    for (let attempt = 0; attempt < config.attemptsPerTick; attempt += 1) {
      if (this.links.size >= config.maxEdges) {
        return;
      }

      const first = Math.min(this.count - 1, Math.floor(this.random() * this.count));

      if ((this.degree[first] ?? 0) >= config.maxDegree) {
        continue;
      }

      const firstX = positionsX[first] ?? 0;
      const firstY = positionsY[first] ?? 0;
      const gridX = Math.floor((firstX + this.width / 2) / cellSize);
      const gridY = Math.floor((firstY + this.height / 2) / cellSize);
      this.candidates.length = 0;

      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const bucket = this.buckets.get(this.bucketKey(gridX + offsetX, gridY + offsetY));

          if (!bucket) {
            continue;
          }

          for (const second of bucket) {
            if (second === first || (this.degree[second] ?? 0) >= config.maxDegree) {
              continue;
            }

            const dx = (positionsX[second] ?? 0) - firstX;
            const dy = (positionsY[second] ?? 0) - firstY;
            const distanceSquared = dx * dx + dy * dy;

            if (distanceSquared < minCreate * minCreate || distanceSquared > maxCreateSquared) {
              continue;
            }

            const key = this.pairKey(first, second);

            if (!this.links.has(key)) {
              this.candidates.push(second);
            }
          }
        }
      }

      if (this.candidates.length === 0 || this.random() > config.createChance) {
        continue;
      }

      const second = this.candidates[Math.floor(this.random() * this.candidates.length)];

      if (second === undefined) {
        continue;
      }

      const key = this.pairKey(first, second);

      if (this.links.has(key)) {
        continue;
      }

      const phaseDuration = 0.34 + this.random() * 0.36;
      const link: ConstellationLink = {
        a: first,
        b: second,
        phase: "in",
        age: 0,
        phaseDuration,
        opacity: 0,
        baseOpacity: 0.3,
        holdDuration: 1.4 + this.random() * 2.3,
        outDuration: 0.42 + this.random() * 0.38,
      };
      this.links.set(key, link);
      this.degree[first] = (this.degree[first] ?? 0) + 1;
      this.degree[second] = (this.degree[second] ?? 0) + 1;
    }
  }

  /**
   * 把当前可见连线写入 LineSegments 所需的扁平缓冲。
   * positions 每条边 6 个浮点数，alphas 每条边 2 个浮点数。
   */
  writeVertices(
    positions: Float32Array,
    alphas: Float32Array,
    maxEdges: number,
    morph: number,
  ): number {
    const globalVisibility = getLinkGlobalVisibility(morph);
    let written = 0;

    if (globalVisibility <= 0) {
      return 0;
    }

    for (const link of this.links.values()) {
      if (written >= maxEdges) {
        break;
      }

      const alpha = link.opacity * globalVisibility;

      if (alpha <= 0.002) {
        continue;
      }

      const positionOffset = written * 6;
      const alphaOffset = written * 2;
      positions[positionOffset] = this.lastX[link.a] ?? 0;
      positions[positionOffset + 1] = this.lastY[link.a] ?? 0;
      positions[positionOffset + 2] = 0;
      positions[positionOffset + 3] = this.lastX[link.b] ?? 0;
      positions[positionOffset + 4] = this.lastY[link.b] ?? 0;
      positions[positionOffset + 5] = 0;
      alphas[alphaOffset] = alpha;
      alphas[alphaOffset + 1] = alpha;
      written += 1;
    }

    return written;
  }

  snapshot(): ConstellationLinkSnapshot[] {
    const result: ConstellationLinkSnapshot[] = [];

    for (const link of this.links.values()) {
      const ax = this.lastX[link.a] ?? 0;
      const ay = this.lastY[link.a] ?? 0;
      const bx = this.lastX[link.b] ?? 0;
      const by = this.lastY[link.b] ?? 0;
      result.push({
        a: link.a,
        b: link.b,
        distance: Math.hypot(bx - ax, by - ay),
        opacity: link.opacity,
        phase: link.phase,
      });
    }

    return result;
  }
}
