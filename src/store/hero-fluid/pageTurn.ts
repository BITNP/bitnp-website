import { clamp01, smoothstep } from "./types";

/** 下一节完成划入时，粒子已经全部散开的滚动进度节点。 */
export const HERO_DISSOLVE_END = 0.68;
/** 回程时触点凝聚到末段，给归位力留出稳定字形的时间。 */
export const HERO_GATHER_START = 0.12;
export const MATRIX_FADE_END = 0.42;
export const SNAP_OMEGA = 7.2;
export const SNAP_SETTLE_TIME = 0.9;
export const SNAP_COMMIT_VELOCITY = 0.45;
export const HERO_POINTER_EPSILON = 0.0005;
/** 保留少量线性项，让翻页起势和回程两端都没有迟滞死区。 */
export const PAGE_EASE_OUT_WEIGHT = 0.45;

export type TurnDirection = -1 | 0 | 1;
export type SnapTarget = 0 | 1;

export interface PageTurnVisualState {
  pageEase: number;
  pageShiftPx: number;
  matrixOpacity: number;
}

export const easeInOutCubic = (progress: number): number => {
  const p = clamp01(progress);

  if (p < 0.5) {
    return 4 * p * p * p;
  }

  const inverse = -2 * p + 2;
  return 1 - (inverse * inverse * inverse) / 2;
};

export const easePageSlide = (progress: number): number => {
  const p = clamp01(progress);
  const easedOut = 1 - (1 - p) ** 3;
  return p * (1 - PAGE_EASE_OUT_WEIGHT) + easedOut * PAGE_EASE_OUT_WEIGHT;
};

const BEZIER_TABLE_SIZE = 1024;

export type CubicBezierEasing = (progress: number) => number;

/** 采样 CSS cubic-bezier 曲线，预计算查找表以适配逐粒子高频调用。 */
export const createCubicBezierEasing = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): CubicBezierEasing => {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
  const samples = new Float32Array(BEZIER_TABLE_SIZE + 1);

  for (let index = 0; index <= BEZIER_TABLE_SIZE; index += 1) {
    const targetX = index / BEZIER_TABLE_SIZE;
    let low = 0;
    let high = 1;

    for (let iteration = 0; iteration < 20; iteration += 1) {
      const middle = (low + high) * 0.5;

      if (sampleX(middle) < targetX) {
        low = middle;
      } else {
        high = middle;
      }
    }

    samples[index] = sampleY((low + high) * 0.5);
  }

  return (progress: number): number => {
    const p = clamp01(progress);

    if (p <= 0 || p >= 1) {
      return p;
    }

    const scaled = p * BEZIER_TABLE_SIZE;
    const index = Math.floor(scaled);
    const nextIndex = Math.min(BEZIER_TABLE_SIZE, index + 1);
    const fraction = scaled - index;
    return samples[index]! + (samples[nextIndex]! - samples[index]!) * fraction;
  };
};

/** 粒子炸开沿路径的位移曲线，对应 CSS cubic-bezier(0.4, 0, 0.2, 1)。 */
export const easeExplode = createCubicBezierEasing(0.4, 0, 0.2, 1);

const getDissolveProgress = (progress: number): number => {
  return clamp01(progress / HERO_DISSOLVE_END);
};

export const getPageTurnVisualState = (
  progress: number,
  viewportHeight: number,
): PageTurnVisualState => {
  const p = clamp01(progress);
  const pageEase = easePageSlide(p);

  return {
    pageEase,
    // 自然文档流里下一节的上边缘是 vh * (1 - p)，非线性曲线把它改成 vh * (1 - ease)。
    pageShiftPx: viewportHeight * (p - pageEase),
    matrixOpacity: 1 - smoothstep(0, MATRIX_FADE_END, p),
  };
};

export const isHeroPointerPhase = (progress: number): boolean => {
  return progress <= HERO_POINTER_EPSILON;
};

export const isAmbientPointerPhase = (progress: number): boolean => {
  return progress >= 1 - HERO_POINTER_EPSILON;
};

/**
 * 回程与去程共用同一份进度，但炸开和凝实不必是同一个静态函数：
 * 去程在 HERO_DISSOLVE_END 前散开，回程一离开终点就立即开始凝实。
 * 这里用很短的状态滤波吸收方向切换，避免反向时形态跳变。
 */
export class MorphTimeline {
  private current: number;
  private lastDirection: TurnDirection;

  constructor(initialProgress = 0) {
    const p = clamp01(initialProgress);
    this.current = p >= 1 ? 1 : p <= 0 ? 0 : getDissolveProgress(p);
    this.lastDirection = 1;
  }

  get value(): number {
    return this.current;
  }

  reset(progress = 0): void {
    const p = clamp01(progress);
    this.current = p >= 1 ? 1 : p <= 0 ? 0 : getDissolveProgress(p);
    this.lastDirection = 1;
  }

  getTarget(progress: number, direction: TurnDirection): number {
    const p = clamp01(progress);

    if (p >= 1) {
      return 1;
    }

    if (p <= 0) {
      return 0;
    }

    const effectiveDirection: TurnDirection = direction === 0 ? this.lastDirection : direction;

    if (effectiveDirection < 0) {
      return smoothstep(HERO_GATHER_START, 1, p);
    }

    return getDissolveProgress(p);
  }

  update(progress: number, dt: number, direction: TurnDirection): number {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const p = clamp01(progress);

    if (direction !== 0) {
      this.lastDirection = direction;
    }

    const target = this.getTarget(p, direction);
    const smoothing = 1 - Math.exp(-safeDt * 38);
    this.current += (target - this.current) * smoothing;

    if (target === 0 && this.current < 0.002) {
      this.current = 0;
    } else if (target === 1 && this.current > 0.998) {
      this.current = 1;
    }

    return this.current;
  }
}

export const chooseSnapTarget = (progress: number, velocity: number): SnapTarget => {
  if (velocity >= SNAP_COMMIT_VELOCITY) {
    return 1;
  }

  if (velocity <= -SNAP_COMMIT_VELOCITY) {
    return 0;
  }

  return progress >= 0.5 ? 1 : 0;
};

/**
 * 临界阻尼吸附的解析解。初始速度取 0，因此从中间位置出发不会越过目标端点。
 */
export class SnapMotion {
  readonly target: SnapTarget;
  private readonly startProgress: number;
  private elapsed = 0;
  private currentProgress: number;
  private currentVelocity = 0;
  private finished = false;

  constructor(progress: number, target: SnapTarget) {
    this.target = target;
    this.startProgress = clamp01(progress);
    this.currentProgress =
      this.target === 1 ? Math.min(this.startProgress, 1) : Math.max(this.startProgress, 0);
  }

  get done(): boolean {
    return this.finished;
  }

  get progress(): number {
    return this.currentProgress;
  }

  get velocity(): number {
    return this.currentVelocity;
  }

  step(dt: number): number {
    if (this.finished) {
      return this.currentProgress;
    }

    this.elapsed += Math.max(0, Math.min(dt, 0.25));
    const target = this.target;
    const offset = this.startProgress - target;
    const coefficient = SNAP_OMEGA * offset;
    const decay = Math.exp(-SNAP_OMEGA * this.elapsed);
    const raw = target + (offset + coefficient * this.elapsed) * decay;
    this.currentProgress = target === 1 ? Math.min(1, raw) : Math.max(0, raw);
    this.currentVelocity =
      (coefficient - SNAP_OMEGA * (offset + coefficient * this.elapsed)) * decay;

    if (
      this.elapsed >= SNAP_SETTLE_TIME ||
      (Math.abs(this.currentProgress - target) < 0.001 && Math.abs(this.currentVelocity) < 0.02)
    ) {
      this.currentProgress = target;
      this.currentVelocity = 0;
      this.finished = true;
    }

    return this.currentProgress;
  }
}
