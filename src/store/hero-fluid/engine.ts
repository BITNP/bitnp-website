import { rgbToCss } from "./palette";
import {
  PIXEL_NODE_STRIDE,
  PIXEL_PITCH,
  SLOGAN_REFERENCE_WIDTH,
  getConstellationNodeCount,
  type PixelParticle,
} from "./pixels";
import { AdaptivePixelFluid } from "./adaptiveFluid";
import { ConstellationField, createConstellationConfig } from "./constellations";
import { INTRO_DURATION, sampleIntro, type IntroSample } from "./intro";
import {
  MorphTimeline,
  easeExplode,
  isAmbientPointerPhase,
  isHeroPointerPhase,
  type TurnDirection,
} from "./pageTurn";
import {
  HERO_QUALITY_BUDGETS,
  clamp,
  clamp01,
  lerp,
  nextQualityTier,
  smoothstep,
  type HeroPalette,
  type HeroQualityTier,
} from "./types";

export interface BackdropBand {
  top: number;
  bottom: number;
}

export interface HeroFluidEngineOptions {
  canvas: HTMLCanvasElement;
  viewportWidth: number;
  viewportHeight: number;
  particles: readonly PixelParticle[];
  palette: HeroPalette;
  tier: HeroQualityTier;
  initialPageProgress?: number;
  /** 首次进入页面时是否播放从屏幕中心喷涌、旋绕并收回字形的入场动画（对齐 PR #25）。 */
  playIntro?: boolean;
  resolveOrangeBand?: () => BackdropBand | null;
  onTierChange?: (tier: HeroQualityTier) => void;
}

export interface EngineDebugSnapshot {
  tier: HeroQualityTier;
  morph: number;
  introActive: boolean;
  links: number;
  frameTimeEmaMs: number;
  particles: number;
  nodes: number;
  solver: "TS";
}

interface HeroPointer {
  active: boolean;
  x: number;
  y: number;
  lastSampleAt: number;
}

interface AmbientPointer {
  active: boolean;
  x: number;
  y: number;
  rawVx: number;
  rawVy: number;
  vx: number;
  vy: number;
  lastSampleAt: number;
}

const BASE_DENSITY_AREA = 1_800_000;
const AMBIENT_ALPHA = 77;
const WAKE_SPRING = 5.2;
const WAKE_DAMPING = 4;
const MAX_WAKE_OFFSET = 46;
/** 尾流位移或速度低于该阈值（CSS 像素）即归零，避免指数衰减残留让高刷重绘永不降频。 */
const WAKE_SETTLE_EPSILON = 0.01;
const LINK_BUCKETS = 8;
const POINTER_GRAB_DISTANCE = 140;
const POINTER_GRAB_MAX_OPACITY = 0.62;
const POINTER_GRAB_MAX_LINKS = 10;
/** 背景星座缓慢漂移时按约 60Hz 重绘，高刷屏不必逐刷新提交整张画布。 */
const AMBIENT_IDLE_FRAME_SECONDS = 1 / 60;
/** 背景落定后保留一小段满帧过渡，随后再降低缓慢漂移的重绘频率。 */
const AMBIENT_IDLE_GRACE_SECONDS = 0.5;

const packRgba = (red: number, green: number, blue: number, alpha: number): number => {
  return (((alpha & 255) << 24) | ((blue & 255) << 16) | ((green & 255) << 8) | (red & 255)) >>> 0;
};

export const isCanvas2dAvailable = (): boolean => {
  if (typeof document === "undefined") {
    return false;
  }

  try {
    return document.createElement("canvas").getContext("2d") !== null;
  } catch {
    return false;
  }
};

/**
 * 自写 Canvas2D 像素流体引擎。
 * 9,520 个平面像素由 TypeScript 速度场、局部流体记忆和笔划偏转驱动；
 * 每组像素共用一个星座节点目标，节点持续缓慢飘动；去程先膨胀飞散、后缩小并连成星座。
 */
export class HeroFluidEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly palette: HeroPalette;
  private readonly particles: readonly PixelParticle[];
  private readonly nodeCount: number;
  private readonly flow: AdaptivePixelFluid;
  private readonly timeline: MorphTimeline;
  private readonly onTierChange?: (tier: HeroQualityTier) => void;
  private readonly resolveOrangeBand?: () => BackdropBand | null;
  private readonly nodeTargetX: Float64Array;
  private readonly nodeTargetY: Float64Array;
  private readonly flightControlX: Float64Array;
  private readonly flightControlY: Float64Array;
  private readonly wakeOffsetX: Float64Array;
  private readonly wakeOffsetY: Float64Array;
  private readonly wakeVelocityX: Float64Array;
  private readonly wakeVelocityY: Float64Array;
  private readonly linkX: Float64Array;
  private readonly linkY: Float64Array;
  private readonly pointerLinkIndices = new Int32Array(POINTER_GRAB_MAX_LINKS);
  private readonly pointerLinkDistances = new Float64Array(POINTER_GRAB_MAX_LINKS);
  private readonly introSample: IntroSample = { x: 0, y: 0, sizeUnits: 4.56, visible: true };
  private readonly restColor: number;
  private readonly starCss: string;
  private readonly starOnOrangeCss: string;
  private readonly lineCss: string;
  private readonly lineOnOrangeCss: string;
  private readonly linkBuckets: number[][][] = Array.from({ length: 2 }, () =>
    Array.from({ length: LINK_BUCKETS }, () => []),
  );
  private readonly heroPointer: HeroPointer = {
    active: false,
    x: 0,
    y: 0,
    lastSampleAt: 0,
  };
  private readonly ambientPointer: AmbientPointer = {
    active: false,
    x: 0,
    y: 0,
    rawVx: 0,
    rawVy: 0,
    vx: 0,
    vy: 0,
    lastSampleAt: 0,
  };

  private context: CanvasRenderingContext2D;
  private imageData: ImageData;
  private words: Uint32Array;
  private constellations: ConstellationField;
  private linkPositions: Float32Array;
  private linkAlphas: Float32Array;
  private linkCapacity = 1;
  private width: number;
  private height: number;
  private logoWidth: number;
  private logoScale: number;
  private density = 1;
  private pixelWidth = 1;
  private pixelHeight = 1;
  private tier: HeroQualityTier;
  private pageProgress: number;
  private previousPageProgress: number;
  private elapsed = 0;
  private readonly playIntro: boolean;
  private introElapsed = 0;
  private disposed = false;
  private simulationResting = false;
  private frameTimeEmaMs = 16.7;
  private slowTime = 0;
  private downgradeCooldown = 0;
  private hasWakeMotion = false;
  private ambientIdleAccumulator = 0;
  private ambientIdleTime = 0;
  private deferredRenderDt = 0;
  private hasDirtyPixelBounds = false;
  private dirtyPixelLeft = 0;
  private dirtyPixelTop = 0;
  private dirtyPixelRight = 0;
  private dirtyPixelBottom = 0;

  constructor(options: HeroFluidEngineOptions) {
    if (options.particles.length === 0) {
      throw new Error("The slogan pixel mask is empty.");
    }

    this.canvas = options.canvas;
    this.width = Math.max(1, options.viewportWidth);
    this.height = Math.max(1, options.viewportHeight);
    this.logoWidth = Math.min(this.width, SLOGAN_REFERENCE_WIDTH);
    this.logoScale = this.logoWidth / SLOGAN_REFERENCE_WIDTH;
    this.palette = options.palette;
    this.particles = options.particles;
    this.restColor = packRgba(
      Math.round(this.palette.accent.r),
      Math.round(this.palette.accent.g),
      Math.round(this.palette.accent.b),
      255,
    );
    this.starCss = rgbToCss(this.palette.star);
    this.starOnOrangeCss = rgbToCss(this.palette.starOnOrange);
    this.lineCss = rgbToCss(this.palette.constellationLine);
    this.lineOnOrangeCss = rgbToCss(this.palette.constellationLineOnOrange);
    this.nodeCount = getConstellationNodeCount(this.particles.length);
    this.tier = options.tier;
    this.onTierChange = options.onTierChange;
    this.resolveOrangeBand = options.resolveOrangeBand;
    this.pageProgress = clamp(options.initialPageProgress ?? 0, 0, 1);
    this.previousPageProgress = this.pageProgress;
    this.playIntro = options.playIntro ?? false;
    // 中途进入（例如从后续区块回到首屏）不再重复入场动画。
    this.introElapsed = this.pageProgress > 0 || !this.playIntro ? INTRO_DURATION : 0;
    this.timeline = new MorphTimeline(this.pageProgress);
    this.flow = new AdaptivePixelFluid(
      this.particles.map((particle) => ({
        x: particle.homeX,
        y: particle.homeY,
        q: particle.fluidQ,
        driftX: particle.driftX,
        driftY: particle.driftY,
      })),
    );
    this.nodeTargetX = new Float64Array(this.nodeCount);
    this.nodeTargetY = new Float64Array(this.nodeCount);
    // 炸开控制点只依赖像素静态数据，启动时预算避免过渡帧重复三角函数。
    this.flightControlX = new Float64Array(this.particles.length);
    this.flightControlY = new Float64Array(this.particles.length);
    for (let index = 0; index < this.particles.length; index += 1) {
      const particle = this.particles[index]!;
      this.flightControlX[index] =
        particle.homeX + Math.cos(particle.flightAngle) * particle.flightDistance;
      this.flightControlY[index] =
        particle.homeY + Math.sin(particle.flightAngle) * particle.flightDistance;
    }
    this.wakeOffsetX = new Float64Array(this.nodeCount);
    this.wakeOffsetY = new Float64Array(this.nodeCount);
    this.wakeVelocityX = new Float64Array(this.nodeCount);
    this.wakeVelocityY = new Float64Array(this.nodeCount);
    this.linkX = new Float64Array(this.nodeCount);
    this.linkY = new Float64Array(this.nodeCount);
    this.resetSimulation();

    const context = this.canvas.getContext("2d");

    if (!context) {
      throw new Error("Canvas 2D is unavailable for the pixel fluid field.");
    }

    this.context = context;
    this.imageData = context.createImageData(1, 1);
    this.words = new Uint32Array(this.imageData.data.buffer);
    this.constellations = new ConstellationField(
      this.nodeCount,
      this.width,
      this.height,
      this.createConfig(),
    );
    this.linkPositions = new Float32Array(this.linkCapacity * 6);
    this.linkAlphas = new Float32Array(this.linkCapacity * 2);
    this.configureSurface();
    this.allocateLinkBuffers();
    this.render(0, 0, false, isAmbientPointerPhase(this.pageProgress) || this.pageProgress > 0);
  }

  private get budget() {
    return HERO_QUALITY_BUDGETS[this.tier];
  }

  private resetSimulation(): void {
    this.flow.reset();
  }

  private createConfig() {
    return createConstellationConfig(
      this.width,
      this.height,
      this.budget.linkAttempts,
      this.tier === "low",
    );
  }

  private configureSurface(): void {
    const dpr = window.devicePixelRatio || 1;
    const areaScale = Math.sqrt(BASE_DENSITY_AREA / Math.max(1, this.width * this.height));
    this.density = Math.min(1.35, dpr, areaScale);
    this.logoWidth = Math.min(this.width, SLOGAN_REFERENCE_WIDTH);
    this.logoScale = this.logoWidth / SLOGAN_REFERENCE_WIDTH;
    this.pixelWidth = Math.max(1, Math.round(this.width * this.density));
    this.pixelHeight = Math.max(1, Math.round(this.height * this.density));
    this.canvas.width = this.pixelWidth;
    this.canvas.height = this.pixelHeight;
    this.hasDirtyPixelBounds = false;
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.imageData = this.context.createImageData(this.pixelWidth, this.pixelHeight);
    this.words = new Uint32Array(this.imageData.data.buffer);
  }

  private allocateLinkBuffers(): void {
    const config = this.createConfig();
    const maxByDegree = Math.floor((this.nodeCount * config.maxDegree) / 2);
    this.linkCapacity = Math.max(1, Math.min(config.maxEdges, maxByDegree));
    this.linkPositions = new Float32Array(this.linkCapacity * 6);
    this.linkAlphas = new Float32Array(this.linkCapacity * 2);
  }

  get currentTier(): HeroQualityTier {
    return this.tier;
  }
  get currentMorph(): number {
    return this.timeline.value;
  }
  get particleCount(): number {
    return this.particles.length;
  }
  get constellationNodeCount(): number {
    return this.nodeCount;
  }

  get introActive(): boolean {
    return this.playIntro && this.introElapsed < INTRO_DURATION;
  }

  setPageProgress(progress: number): void {
    this.pageProgress = clamp(progress, 0, 1);

    // 一旦离开首屏就结束入场动画，回程时直接呈现完整字形。
    if (this.pageProgress > 0) {
      this.introElapsed = INTRO_DURATION;
    }
  }

  clearPointer(): void {
    this.heroPointer.active = false;
    this.ambientPointer.active = false;
    this.ambientPointer.rawVx = 0;
    this.ambientPointer.rawVy = 0;
    this.ambientPointer.vx = 0;
    this.ambientPointer.vy = 0;
  }

  setPointerSample(clientX: number, clientY: number): void {
    // 入场飞行期间不接受鼠标施力，避免粒子中途偏离喷涌与收回轨迹。
    if (this.introActive) {
      return;
    }

    const now = performance.now() / 1000;

    if (isHeroPointerPhase(this.pageProgress)) {
      const x = (clientX - this.width / 2) / this.logoScale;
      const y = (clientY - this.height / 2) / this.logoScale;
      const pointer = this.heroPointer;

      if (pointer.active) {
        const elapsed = now - pointer.lastSampleAt;
        if (elapsed > 0.0001 && elapsed < 0.18) {
          this.flow.addStroke(pointer.x, pointer.y, x, y, elapsed);
        }
      }

      pointer.active = true;
      pointer.x = x;
      pointer.y = y;
      pointer.lastSampleAt = now;
      this.ambientPointer.active = false;
      return;
    }

    this.heroPointer.active = false;

    if (!isAmbientPointerPhase(this.pageProgress)) {
      this.ambientPointer.active = false;
      return;
    }

    const pointer = this.ambientPointer;
    const x = clientX - this.width / 2;
    const y = clientY - this.height / 2;

    if (pointer.active) {
      const elapsed = now - pointer.lastSampleAt;

      if (elapsed > 0.002 && elapsed < 0.15) {
        pointer.rawVx = lerp(pointer.rawVx, (x - pointer.x) / elapsed, 0.65);
        pointer.rawVy = lerp(pointer.rawVy, (y - pointer.y) / elapsed, 0.65);
      }
    } else {
      pointer.rawVx = 0;
      pointer.rawVy = 0;
      pointer.vx = 0;
      pointer.vy = 0;
    }

    pointer.active = true;
    pointer.x = x;
    pointer.y = y;
    pointer.lastSampleAt = now;
  }

  update(rawDtSeconds: number): void {
    if (this.disposed) {
      return;
    }

    const rawDt = Math.max(0, rawDtSeconds);

    if (rawDt <= 0) {
      return;
    }

    const particleDt = clamp(rawDt, 0, 0.25);
    this.elapsed += particleDt;

    if (this.introElapsed < INTRO_DURATION) {
      this.introElapsed = Math.min(INTRO_DURATION, this.introElapsed + particleDt);
    }

    const deltaProgress = this.pageProgress - this.previousPageProgress;
    const direction: TurnDirection =
      deltaProgress > 0.00002 ? 1 : deltaProgress < -0.00002 ? -1 : 0;
    const morph = this.timeline.update(this.pageProgress, particleDt, direction);
    this.previousPageProgress = this.pageProgress;
    const ambientSettled = isAmbientPointerPhase(this.pageProgress) && morph >= 0.999;

    if (ambientSettled) {
      if (!this.simulationResting) {
        this.resetSimulation();
        this.simulationResting = true;
      }
    } else {
      this.simulationResting = false;
      if (this.flow.life > 0) {
        const simulationDt = clamp(rawDt, 0, 0.025);
        const substeps = Math.max(1, Math.min(3, Math.ceil(simulationDt * 120 - 1e-6)));
        for (let stepIndex = 0; stepIndex < substeps; stepIndex += 1) {
          this.flow.step(simulationDt / substeps);
        }
      }
    }

    // 首屏完全落定且没有残留水流、尾流或连线时，像素与底色都未变化，
    // 跳过整帧重绘可让空闲占用回到仅保留 rAF 心跳的水平。
    if (
      this.pageProgress <= 0 &&
      morph === 0 &&
      this.introElapsed >= INTRO_DURATION &&
      this.flow.life === 0 &&
      !this.hasWakeMotion &&
      this.constellations.activeCount === 0
    ) {
      this.ambientIdleAccumulator = 0;
      this.ambientIdleTime = 0;
      this.deferredRenderDt = 0;
      return;
    }

    const allowNewLinks =
      isAmbientPointerPhase(this.pageProgress) || (direction >= 0 && this.pageProgress > 0);
    let renderDt = particleDt;
    const ambientPointer = this.ambientPointer;
    // 指针悬停但已静止、或光标刚快速移动准备激起尾流时，仍然按 60Hz 空闲节流；
    // 只有真正存在尾流位移或持续运动时才回到满帧重绘。
    const pointerWaking =
      ambientPointer.active &&
      performance.now() / 1000 - ambientPointer.lastSampleAt < 0.15 &&
      Math.hypot(ambientPointer.rawVx, ambientPointer.rawVy) > 8;
    const canThrottleAmbient = ambientSettled && !this.hasWakeMotion && !pointerWaking;

    if (canThrottleAmbient) {
      this.ambientIdleTime += particleDt;

      if (this.ambientIdleTime <= AMBIENT_IDLE_GRACE_SECONDS) {
        this.ambientIdleAccumulator = 0;
      } else {
        this.ambientIdleAccumulator += particleDt;

        if (this.ambientIdleAccumulator < AMBIENT_IDLE_FRAME_SECONDS) {
          this.deferredRenderDt += particleDt;
          return;
        }

        this.ambientIdleAccumulator -= AMBIENT_IDLE_FRAME_SECONDS;
        renderDt += this.deferredRenderDt;
        this.deferredRenderDt = 0;
      }
    } else {
      this.ambientIdleTime = 0;
      this.ambientIdleAccumulator = 0;

      if (this.deferredRenderDt > 0) {
        renderDt += this.deferredRenderDt;
        this.deferredRenderDt = 0;
      }
    }

    this.render(
      renderDt,
      morph,
      isAmbientPointerPhase(this.pageProgress) && this.ambientPointer.active,
      allowNewLinks,
    );
    this.monitorPerformance(rawDt);
  }

  /** 只提交本帧与上一帧实际写入的像素矩形，避免每次重绘都整屏上传 ImageData。 */
  private commitPixelBuffer(left: number, top: number, right: number, bottom: number): void {
    let mergedLeft = left;
    let mergedTop = top;
    let mergedRight = right;
    let mergedBottom = bottom;

    if (this.hasDirtyPixelBounds) {
      mergedLeft = Math.min(mergedLeft, this.dirtyPixelLeft);
      mergedTop = Math.min(mergedTop, this.dirtyPixelTop);
      mergedRight = Math.max(mergedRight, this.dirtyPixelRight);
      mergedBottom = Math.max(mergedBottom, this.dirtyPixelBottom);
    }

    if (mergedLeft >= mergedRight || mergedTop >= mergedBottom) {
      this.hasDirtyPixelBounds = false;
      return;
    }

    this.context.putImageData(
      this.imageData,
      0,
      0,
      mergedLeft,
      mergedTop,
      mergedRight - mergedLeft,
      mergedBottom - mergedTop,
    );
    this.dirtyPixelLeft = mergedLeft;
    this.dirtyPixelTop = mergedTop;
    this.dirtyPixelRight = mergedRight;
    this.dirtyPixelBottom = mergedBottom;
    this.hasDirtyPixelBounds = true;
  }

  private updateAmbientPointerVelocity(dt: number, active: boolean): void {
    const pointer = this.ambientPointer;

    if (!active) {
      pointer.vx = 0;
      pointer.vy = 0;
      return;
    }

    const idle = Math.max(0, performance.now() / 1000 - pointer.lastSampleAt);
    const decay = Math.exp(-idle / 0.06);
    const blend = 1 - Math.exp(-dt * 16);
    pointer.vx = lerp(pointer.vx, pointer.rawVx * decay, blend);
    pointer.vy = lerp(pointer.vy, pointer.rawVy * decay, blend);
  }

  private render(
    dt: number,
    morph: number,
    ambientPointerActive: boolean,
    allowNewLinks: boolean,
  ): void {
    const words = this.words;
    const width = this.pixelWidth;
    const height = this.pixelHeight;
    const density = this.density;
    const logoScale = this.logoScale;
    const safeLogoScale = Math.max(0.001, logoScale);
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const coordinateScale = logoScale * density;
    const minDimension = Math.min(this.width, this.height);
    const area = this.width * this.height;
    const nodeScale = clamp(Math.sqrt(area / (1440 * 900)), 0.72, 1.08);
    const restSizeCss = (PIXEL_PITCH + 0.56) * logoScale;
    const accent = this.palette.accent;
    const restColor = this.restColor;
    const particles = this.particles;

    // 首屏静息/搅动阶段没有飞行与星座，按统一方块半径直接写像素缓冲。
    if (
      morph === 0 &&
      this.introElapsed >= INTRO_DURATION &&
      !this.hasWakeMotion &&
      this.constellations.activeCount === 0 &&
      !allowNewLinks &&
      !ambientPointerActive
    ) {
      words.fill(0);
      const radius = Math.max(0.5, restSizeCss * density * 0.5);
      const flowX = this.flow.x;
      const flowY = this.flow.y;
      const particleCount = particles.length;
      let dirtyLeft = width;
      let dirtyTop = height;
      let dirtyRight = 0;
      let dirtyBottom = 0;

      for (let index = 0; index < particleCount; index += 1) {
        const px = centerX + flowX[index]! * coordinateScale;
        const py = centerY + flowY[index]! * coordinateScale;
        const left = Math.max(0, Math.round(px - radius));
        const right = Math.min(width, Math.max(left + 1, Math.round(px + radius)));
        const top = Math.max(0, Math.round(py - radius));
        const bottom = Math.min(height, Math.max(top + 1, Math.round(py + radius)));

        if (left < right && top < bottom) {
          for (let row = top; row < bottom; row += 1) {
            words.fill(restColor, row * width + left, row * width + right);
          }
          dirtyLeft = Math.min(dirtyLeft, left);
          dirtyTop = Math.min(dirtyTop, top);
          dirtyRight = Math.max(dirtyRight, right);
          dirtyBottom = Math.max(dirtyBottom, bottom);
        }
      }

      this.commitPixelBuffer(dirtyLeft, dirtyTop, dirtyRight, dirtyBottom);
      return;
    }

    // 首屏字形阶段不绘制星座和连线，无需每帧读取布局获取反色带。
    const band = morph > 0 ? (this.resolveOrangeBand?.() ?? null) : null;
    const pointer = this.ambientPointer;
    const nodeTargetX = this.nodeTargetX;
    const nodeTargetY = this.nodeTargetY;
    const wakeOffsetX = this.wakeOffsetX;
    const wakeOffsetY = this.wakeOffsetY;
    const wakeVelocityX = this.wakeVelocityX;
    const wakeVelocityY = this.wakeVelocityY;
    this.updateAmbientPointerVelocity(dt, ambientPointerActive);
    const pointerSpeed = Math.hypot(pointer.vx, pointer.vy);
    const wakeActive = ambientPointerActive && pointerSpeed > 8;
    const wakeDecay = Math.exp(-WAKE_DAMPING * dt);

    let anyWakeMotion = false;

    for (let nodeIndex = 0; nodeIndex < this.nodeCount; nodeIndex += 1) {
      const particle = particles[nodeIndex * PIXEL_NODE_STRIDE]!;

      const theta = particle.orbitPhase + this.elapsed * particle.orbitOmega;
      const amplitude = (particle.orbitAmplitudeNorm * minDimension) / safeLogoScale;
      const baseX = (particle.ambientNormX - 0.5) * (this.width / safeLogoScale);
      const baseY = (particle.ambientNormY - 0.5) * (this.height / safeLogoScale);
      // 两个不同频率的简谐分量叠成柔和漫游轨迹，每个节点持续可见地飘动。
      const lissajousX =
        Math.cos(theta) * 0.78 + Math.cos(theta * 1.71 + particle.orbitPhase * 0.6) * 0.28;
      const lissajousY =
        Math.sin(theta) * 0.78 + Math.sin(theta * 1.71 + particle.orbitPhase * 0.6) * 0.28;
      const baseTargetX = baseX + lissajousX * amplitude;
      const baseTargetY = baseY + lissajousY * amplitude * 0.82;
      let offsetX = wakeOffsetX[nodeIndex]!;
      let offsetY = wakeOffsetY[nodeIndex]!;

      if (wakeActive) {
        const deltaX = baseTargetX * logoScale - pointer.x;
        const deltaY = baseTargetY * logoScale - pointer.y;
        const distanceSquared = deltaX * deltaX + deltaY * deltaY;

        if (distanceSquared < 150 * 150) {
          const weight = Math.exp(-distanceSquared / (2 * 72 * 72));
          wakeVelocityX[nodeIndex] = wakeVelocityX[nodeIndex]! + pointer.vx * 0.2 * weight * dt;
          wakeVelocityY[nodeIndex] = wakeVelocityY[nodeIndex]! + pointer.vy * 0.2 * weight * dt;
        }
      }

      let vx = wakeVelocityX[nodeIndex]!;
      let vy = wakeVelocityY[nodeIndex]!;

      if (vx !== 0 || vy !== 0 || offsetX !== 0 || offsetY !== 0) {
        vx = (vx - WAKE_SPRING * offsetX * dt) * wakeDecay;
        vy = (vy - WAKE_SPRING * offsetY * dt) * wakeDecay;
        offsetX = clamp(offsetX + vx * dt, -MAX_WAKE_OFFSET, MAX_WAKE_OFFSET);
        offsetY = clamp(offsetY + vy * dt, -MAX_WAKE_OFFSET, MAX_WAKE_OFFSET);
        wakeVelocityX[nodeIndex] = vx;
        wakeVelocityY[nodeIndex] = vy;
        wakeOffsetX[nodeIndex] = offsetX;
        wakeOffsetY[nodeIndex] = offsetY;

        if (
          Math.abs(vx) < WAKE_SETTLE_EPSILON &&
          Math.abs(vy) < WAKE_SETTLE_EPSILON &&
          Math.abs(offsetX) < WAKE_SETTLE_EPSILON &&
          Math.abs(offsetY) < WAKE_SETTLE_EPSILON
        ) {
          vx = 0;
          vy = 0;
          offsetX = 0;
          offsetY = 0;
          wakeVelocityX[nodeIndex] = 0;
          wakeVelocityY[nodeIndex] = 0;
          wakeOffsetX[nodeIndex] = 0;
          wakeOffsetY[nodeIndex] = 0;
        } else {
          anyWakeMotion = true;
        }
      }

      nodeTargetX[nodeIndex] = baseTargetX + offsetX / safeLogoScale;
      nodeTargetY[nodeIndex] = baseTargetY + offsetY / safeLogoScale;
    }

    this.hasWakeMotion = anyWakeMotion;

    const allConverged = morph >= 1;
    const introActive = morph === 0 && this.introElapsed < INTRO_DURATION;

    if (allConverged) {
      // 全部像素已收敛到星座节点，只有组长参与连线位置写回，不再扫描全部像素。
      for (let nodeIndex = 0; nodeIndex < this.nodeCount; nodeIndex += 1) {
        this.linkX[nodeIndex] = nodeTargetX[nodeIndex]! * logoScale;
        this.linkY[nodeIndex] = nodeTargetY[nodeIndex]! * logoScale;
      }

      // 像素缓冲全程为空，只需清空上一帧的 Canvas2D 星点与连线。
      this.context.clearRect(0, 0, width, height);
      this.hasDirtyPixelBounds = false;
    } else {
      words.fill(0);
      let dirtyLeft = width;
      let dirtyTop = height;
      let dirtyRight = 0;
      let dirtyBottom = 0;

      for (
        let nodeIndex = 0, groupStart = 0;
        groupStart < particles.length;
        nodeIndex += 1, groupStart += PIXEL_NODE_STRIDE
      ) {
        const leader = particles[groupStart]!;
        const groupEnd = Math.min(groupStart + PIXEL_NODE_STRIDE, particles.length);

        for (let index = groupStart; index < groupEnd; index += 1) {
          const particle = particles[index]!;
          const isLeader = index === groupStart;
          const localProgress = clamp01(morph * particle.flightRate);
          let x: number;
          let y: number;
          let sizeCss = restSizeCss;
          let shape = 0;

          if (introActive) {
            // 首次入场复现 PR #25：像素延迟出现、从中央喷涌旋绕，再非线性收回字形位置。
            sampleIntro(
              this.introSample,
              particle.homeX,
              particle.homeY,
              this.introElapsed,
              particle.fluidQ,
              particle,
            );

            if (!this.introSample.visible) {
              continue;
            }

            x = this.introSample.x;
            y = this.introSample.y;
            sizeCss = this.introSample.sizeUnits * logoScale;
          } else if (localProgress >= 1) {
            // 同组像素最终合并成一个星座节点，只绘制组长。
            if (!isLeader) {
              continue;
            }

            x = nodeTargetX[nodeIndex]!;
            y = nodeTargetY[nodeIndex]!;
            shape = 1;
            sizeCss = lerp(1.45, 2.55, leader.nodeSizeNorm) * nodeScale;
          } else {
            x = this.flow.x[index]!;
            y = this.flow.y[index]!;

            if (localProgress > 0) {
              const travel = easeExplode(localProgress);
              const controlX = this.flightControlX[index]!;
              const controlY = this.flightControlY[index]!;
              const inverse = 1 - travel;
              const targetX = nodeTargetX[nodeIndex]!;
              const targetY = nodeTargetY[nodeIndex]!;
              x =
                inverse * inverse * x + 2 * inverse * travel * controlX + travel * travel * targetX;
              y =
                inverse * inverse * y + 2 * inverse * travel * controlY + travel * travel * targetY;
              shape = smoothstep(0.5, 0.98, localProgress);
              const swell =
                1 + 0.36 * Math.sin(Math.PI * clamp01(localProgress / 0.58)) * (1 - shape);
              const nodeCss = lerp(1.45, 2.55, leader.nodeSizeNorm) * nodeScale;
              sizeCss = lerp(restSizeCss * swell, nodeCss, shape);
            }
          }

          // 星座节点改为统一绘制圆点，不再写入方块像素缓冲。
          if (shape < 1) {
            const cssY = this.height / 2 + y * logoScale;
            const onOrange = band !== null && cssY >= band.top && cssY <= band.bottom;
            const target = onOrange ? this.palette.starOnOrange : this.palette.star;
            const radius = Math.max(0.5, sizeCss * density * 0.5);
            const visibleRadius = shape > 0 && onOrange ? radius * 1.08 : radius;
            const px = centerX + x * coordinateScale;
            const py = centerY + y * coordinateScale;
            const left = Math.max(0, Math.round(px - visibleRadius));
            const right = Math.min(width, Math.max(left + 1, Math.round(px + visibleRadius)));
            const top = Math.max(0, Math.round(py - visibleRadius));
            const bottom = Math.min(height, Math.max(top + 1, Math.round(py + visibleRadius)));

            if (left < right && top < bottom) {
              const color =
                shape === 0
                  ? restColor
                  : packRgba(
                      Math.round(lerp(accent.r, target.r, shape)),
                      Math.round(lerp(accent.g, target.g, shape)),
                      Math.round(lerp(accent.b, target.b, shape)),
                      Math.round(lerp(255, AMBIENT_ALPHA, shape)),
                    );

              for (let row = top; row < bottom; row += 1) {
                words.fill(color, row * width + left, row * width + right);
              }
              dirtyLeft = Math.min(dirtyLeft, left);
              dirtyTop = Math.min(dirtyTop, top);
              dirtyRight = Math.max(dirtyRight, right);
              dirtyBottom = Math.max(dirtyBottom, bottom);
            }
          }

          if (isLeader) {
            this.linkX[nodeIndex] = x * logoScale;
            this.linkY[nodeIndex] = y * logoScale;
          }
        }
      }

      this.commitPixelBuffer(dirtyLeft, dirtyTop, dirtyRight, dirtyBottom);
    }

    if (morph > 0) {
      this.drawConstellationStars(morph, band, nodeScale);
    }

    // 去程一开始就允许布线，让连线随炸开同步生长；回程只回收不再新建。
    if (morph > 0 || allowNewLinks || this.constellations.activeCount > 0) {
      this.constellations.update(this.linkX, this.linkY, dt, morph, allowNewLinks);
      const edgeCount = this.constellations.writeVertices(
        this.linkPositions,
        this.linkAlphas,
        this.linkCapacity,
        morph,
      );
      this.drawLinks(edgeCount, band);
    }

    if (ambientPointerActive) {
      this.drawPointerLinks(band);
    }
  }

  /** 每组像素收敛后只保留一个抗锯齿圆点，位于网状连线下方。 */
  private drawConstellationStars(
    morph: number,
    band: BackdropBand | null,
    nodeScale: number,
  ): void {
    const context = this.context;
    const particles = this.particles;
    const centerX = this.pixelWidth / 2;
    const centerY = this.pixelHeight / 2;
    const coordinateScale = this.logoScale * this.density;
    const particlesPerGroup = PIXEL_NODE_STRIDE;

    context.save();
    context.globalAlpha = AMBIENT_ALPHA / 255;

    // 同色圆点合并为一条路径，只切换一次样式并提交一次填充，避免逐点状态切换。
    for (let colorKind = 0; colorKind < 2; colorKind += 1) {
      let pathStarted = false;

      for (let nodeIndex = 0; nodeIndex < this.nodeCount; nodeIndex += 1) {
        const leader = particles[nodeIndex * particlesPerGroup]!;

        if (morph * leader.flightRate < 1) {
          continue;
        }

        const x = this.nodeTargetX[nodeIndex]!;
        const y = this.nodeTargetY[nodeIndex]!;
        const cssY = this.height / 2 + y * this.logoScale;
        const onOrange = band !== null && cssY >= band.top && cssY <= band.bottom;

        if ((onOrange ? 1 : 0) !== colorKind) {
          continue;
        }

        const sizeCss = lerp(1.45, 2.55, leader.nodeSizeNorm) * nodeScale;
        const radius = Math.max(0.5, sizeCss * this.density * 0.5);
        const visibleRadius = onOrange ? radius * 1.08 : radius;
        const drawX = centerX + x * coordinateScale;
        const drawY = centerY + y * coordinateScale;

        if (!pathStarted) {
          context.fillStyle = colorKind === 1 ? this.starOnOrangeCss : this.starCss;
          context.beginPath();
          pathStarted = true;
        }

        // 每个圆点显式开启子路径，避免批量 arc 之间出现连接直线。
        context.moveTo(drawX + visibleRadius, drawY);
        context.arc(drawX, drawY, visibleRadius, 0, Math.PI * 2);
      }

      if (pathStarted) {
        context.fill();
      }
    }

    context.restore();
  }

  /** 仿 vue-particles 的 hover grab：只保留最近的若干节点向指针连线，距离越近越清晰。 */
  private drawPointerLinks(band: BackdropBand | null): void {
    const pointer = this.ambientPointer;
    const maxDistanceSquared = POINTER_GRAB_DISTANCE * POINTER_GRAB_DISTANCE;
    const context = this.context;
    const pixelCenterX = this.pixelWidth / 2;
    const pixelCenterY = this.pixelHeight / 2;
    const pointerX = pixelCenterX + pointer.x * this.density;
    const pointerY = pixelCenterY + pointer.y * this.density;
    const selectedNodes = this.pointerLinkIndices;
    const selectedDistances = this.pointerLinkDistances;
    let selectedCount = 0;

    for (let nodeIndex = 0; nodeIndex < this.nodeCount; nodeIndex += 1) {
      const deltaX = this.linkX[nodeIndex]! - pointer.x;
      const deltaY = this.linkY[nodeIndex]! - pointer.y;
      const distanceSquared = deltaX * deltaX + deltaY * deltaY;

      if (distanceSquared >= maxDistanceSquared) {
        continue;
      }

      if (selectedCount < POINTER_GRAB_MAX_LINKS) {
        let insertAt = selectedCount;

        while (insertAt > 0 && selectedDistances[insertAt - 1]! > distanceSquared) {
          selectedNodes[insertAt] = selectedNodes[insertAt - 1]!;
          selectedDistances[insertAt] = selectedDistances[insertAt - 1]!;
          insertAt -= 1;
        }

        selectedNodes[insertAt] = nodeIndex;
        selectedDistances[insertAt] = distanceSquared;
        selectedCount += 1;
      } else if (distanceSquared < selectedDistances[POINTER_GRAB_MAX_LINKS - 1]!) {
        let insertAt = POINTER_GRAB_MAX_LINKS - 1;

        while (insertAt > 0 && selectedDistances[insertAt - 1]! > distanceSquared) {
          selectedNodes[insertAt] = selectedNodes[insertAt - 1]!;
          selectedDistances[insertAt] = selectedDistances[insertAt - 1]!;
          insertAt -= 1;
        }

        selectedNodes[insertAt] = nodeIndex;
        selectedDistances[insertAt] = distanceSquared;
      }
    }

    if (selectedCount === 0) {
      return;
    }

    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = Math.max(1, this.density * 1.15);

    for (let selectedIndex = 0; selectedIndex < selectedCount; selectedIndex += 1) {
      const nodeIndex = selectedNodes[selectedIndex]!;
      const distance = Math.sqrt(selectedDistances[selectedIndex]!);
      const alpha = POINTER_GRAB_MAX_OPACITY * (1 - distance / POINTER_GRAB_DISTANCE);

      if (alpha <= 0.003) {
        continue;
      }

      const linkX = this.linkX[nodeIndex]!;
      const linkY = this.linkY[nodeIndex]!;
      const cssY = this.height / 2 + linkY;
      const onOrange = band !== null && cssY >= band.top && cssY <= band.bottom;
      context.globalAlpha = alpha;
      context.strokeStyle = onOrange ? this.lineOnOrangeCss : this.lineCss;
      context.beginPath();
      context.moveTo(pixelCenterX + linkX * this.density, pixelCenterY + linkY * this.density);
      context.lineTo(pointerX, pointerY);
      context.stroke();
    }

    context.restore();
  }

  private drawLinks(edgeCount: number, band: BackdropBand | null): void {
    for (const colorBuckets of this.linkBuckets) {
      for (const bucket of colorBuckets) {
        bucket.length = 0;
      }
    }

    const height = this.height;
    const linkAlphas = this.linkAlphas;
    const linkPositions = this.linkPositions;

    for (let edgeIndex = 0; edgeIndex < edgeCount; edgeIndex += 1) {
      const alpha = linkAlphas[edgeIndex * 2]!;

      if (alpha <= 0.003) {
        continue;
      }

      const bucketIndex = Math.min(LINK_BUCKETS - 1, Math.floor(alpha * LINK_BUCKETS));
      const offset = edgeIndex * 6;
      const ax = linkPositions[offset]!;
      const ay = linkPositions[offset + 1]!;
      const bx = linkPositions[offset + 3]!;
      const by = linkPositions[offset + 4]!;
      const viewportAy = height / 2 + ay;
      const viewportBy = height / 2 + by;
      const aOrange = band !== null && viewportAy >= band.top && viewportAy <= band.bottom;
      const bOrange = band !== null && viewportBy >= band.top && viewportBy <= band.bottom;
      const kindA = aOrange ? 1 : 0;
      const kindB = bOrange ? 1 : 0;

      // 连线跨越底色边界时拆成两段，让橙底与米白底分别使用反色。
      if (!band || kindA === kindB) {
        this.linkBuckets[kindA]![bucketIndex]!.push(ax, ay, bx, by);
        continue;
      }

      const boundary = aOrange
        ? viewportBy > viewportAy
          ? band.bottom
          : band.top
        : viewportAy < viewportBy
          ? band.top
          : band.bottom;
      const ratio = clamp01((boundary - viewportAy) / (viewportBy - viewportAy || 1));
      const crossX = ax + (bx - ax) * ratio;
      const crossY = boundary - height / 2;
      this.linkBuckets[kindA]![bucketIndex]!.push(ax, ay, crossX, crossY);
      this.linkBuckets[kindB]![bucketIndex]!.push(crossX, crossY, bx, by);
    }

    const context = this.context;
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = Math.max(1, this.density * 1.08);

    for (let kind = 0; kind < 2; kind += 1) {
      context.strokeStyle = kind === 1 ? this.lineOnOrangeCss : this.lineCss;
      context.lineWidth = Math.max(1, this.density);

      for (let bucketIndex = 0; bucketIndex < LINK_BUCKETS; bucketIndex += 1) {
        const bucket = this.linkBuckets[kind]![bucketIndex]!;

        if (bucket.length === 0) {
          continue;
        }

        context.globalAlpha = (bucketIndex + 0.5) / LINK_BUCKETS;
        context.beginPath();

        for (let offset = 0; offset < bucket.length; offset += 4) {
          context.moveTo(
            this.pixelWidth / 2 + (bucket[offset] ?? 0) * this.density,
            this.pixelHeight / 2 + (bucket[offset + 1] ?? 0) * this.density,
          );
          context.lineTo(
            this.pixelWidth / 2 + (bucket[offset + 2] ?? 0) * this.density,
            this.pixelHeight / 2 + (bucket[offset + 3] ?? 0) * this.density,
          );
        }

        context.stroke();
      }
    }

    context.restore();
  }

  private monitorPerformance(rawDt: number): void {
    if (rawDt > 0.12) {
      return;
    }

    this.frameTimeEmaMs = lerp(this.frameTimeEmaMs, rawDt * 1000, 0.06);
    this.downgradeCooldown = Math.max(0, this.downgradeCooldown - rawDt);
    const thresholdMs = this.tier === "low" ? 38 : 24;

    if (this.frameTimeEmaMs > thresholdMs) {
      this.slowTime += rawDt;
    } else {
      this.slowTime = Math.max(0, this.slowTime - rawDt * 1.5);
    }

    if (this.slowTime > 2.4 && this.downgradeCooldown <= 0) {
      const next = nextQualityTier(this.tier);

      if (next) {
        this.tier = next;
        this.constellations.reseed(this.nodeCount, this.width, this.height, this.createConfig());
        this.onTierChange?.(next);
        this.slowTime = 0;
        this.downgradeCooldown = 2.5;
      }
    }
  }

  resize(viewportWidth: number, viewportHeight: number): void {
    this.width = Math.max(1, viewportWidth);
    this.height = Math.max(1, viewportHeight);
    this.configureSurface();
    this.simulationResting = false;
    this.heroPointer.active = false;
    this.ambientPointer.active = false;
    this.wakeOffsetX.fill(0);
    this.wakeOffsetY.fill(0);
    this.wakeVelocityX.fill(0);
    this.wakeVelocityY.fill(0);
    this.constellations.reseed(this.nodeCount, this.width, this.height, this.createConfig());
    this.allocateLinkBuffers();
    this.render(
      0,
      this.timeline.value,
      false,
      isAmbientPointerPhase(this.pageProgress) || this.pageProgress > 0,
    );
  }

  getDebugSnapshot(): EngineDebugSnapshot {
    return {
      tier: this.tier,
      morph: this.timeline.value,
      introActive: this.introActive,
      links: this.constellations.activeCount,
      frameTimeEmaMs: this.frameTimeEmaMs,
      particles: this.particles.length,
      nodes: this.nodeCount,
      solver: "TS",
    };
  }

  dispose(): void {
    this.disposed = true;
  }
}
