import { describe, expect, it } from "vitest";
import { HeroFluidEngine } from "@/store/hero-fluid/engine";
import { buildHeroPalette } from "@/store/hero-fluid/palette";
import {
  PIXEL_MASK_HEIGHT,
  PIXEL_MASK_WIDTH,
  PIXEL_NODE_STRIDE,
  createPixelParticles,
} from "@/store/hero-fluid/pixels";

interface LineSegment {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

interface DirtyRectCall {
  x: number;
  y: number;
  width: number;
  height: number;
  canvasWidth: number;
  canvasHeight: number;
}

const makeMask = (pixelCount: number): Uint8Array => {
  const mask = new Uint8Array(PIXEL_MASK_WIDTH * PIXEL_MASK_HEIGHT);

  for (let index = 0; index < pixelCount; index += 1) {
    mask[index] = 1;
  }

  return mask;
};

const createContext = () => {
  const drawCalls = {
    putImageData: 0,
    clearRect: 0,
    stroke: 0,
    arc: 0,
    fill: 0,
    segments: [] as LineSegment[],
    dirtyRects: [] as DirtyRectCall[],
  };
  let pathStartX = 0;
  let pathStartY = 0;
  const context = {
    createImageData: (width: number, height: number): ImageData => ({
      data: new Uint8ClampedArray(width * height * 4),
      width,
      height,
      colorSpace: "srgb",
    }),
    putImageData: (
      image: ImageData,
      _dx: number,
      _dy: number,
      dirtyX = 0,
      dirtyY = 0,
      dirtyWidth = image.width,
      dirtyHeight = image.height,
    ): void => {
      drawCalls.putImageData += 1;
      drawCalls.dirtyRects.push({
        x: dirtyX,
        y: dirtyY,
        width: dirtyWidth,
        height: dirtyHeight,
        canvasWidth: image.width,
        canvasHeight: image.height,
      });
    },
    clearRect: (): void => {
      drawCalls.clearRect += 1;
    },
    save: (): void => {},
    restore: (): void => {},
    beginPath: (): void => {},
    moveTo: (x: number, y: number): void => {
      pathStartX = x;
      pathStartY = y;
    },
    lineTo: (x: number, y: number): void => {
      drawCalls.segments.push({ fromX: pathStartX, fromY: pathStartY, toX: x, toY: y });
    },
    stroke: (): void => {
      drawCalls.stroke += 1;
    },
    arc: (): void => {
      drawCalls.arc += 1;
    },
    fill: (): void => {
      drawCalls.fill += 1;
    },
    lineCap: "butt",
    lineJoin: "miter",
    lineWidth: 1,
    strokeStyle: "",
    fillStyle: "",
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;

  return { context, drawCalls };
};

const createTestEngine = (particleCount = 620, playIntro = false) => {
  const particles = createPixelParticles(makeMask(particleCount));
  const { context, drawCalls } = createContext();
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "getContext", { value: () => context });
  const engine = new HeroFluidEngine({
    canvas,
    viewportWidth: 1024,
    viewportHeight: 768,
    particles,
    palette: buildHeroPalette(
      { r: 255, g: 150, b: 68 },
      { r: 188, g: 92, b: 42 },
      { r: 143, g: 73, b: 38 },
      { r: 255, g: 243, b: 222 },
    ),
    tier: "high",
    playIntro,
  });

  return { engine, drawCalls };
};

describe("HeroFluidEngine 分组星座", () => {
  it("按分组创建节点并在炸开过程中正常渲染", () => {
    const { engine, drawCalls } = createTestEngine();

    expect(engine.getDebugSnapshot()).toMatchObject({
      particles: 620,
      nodes: Math.ceil(620 / PIXEL_NODE_STRIDE),
      solver: "TS",
    });
    expect(engine.getDebugSnapshot().nodes).toBe(Math.ceil(620 / 48));

    engine.setPageProgress(0.3);
    engine.update(1 / 60);
    expect(drawCalls.putImageData).toBeGreaterThan(1);
    engine.dispose();
  });

  it("星座视图下每组像素只绘制一个圆点", () => {
    const { engine, drawCalls } = createTestEngine();
    engine.setPageProgress(1);

    for (let frame = 0; frame < 12; frame += 1) {
      engine.update(1 / 60);
    }

    const arcBefore = drawCalls.arc;
    const fillBefore = drawCalls.fill;
    engine.update(1 / 60);
    const nodeCount = engine.getDebugSnapshot().nodes;
    expect(drawCalls.arc - arcBefore).toBe(nodeCount);
    expect(drawCalls.fill - fillBefore).toBeGreaterThanOrEqual(1);
    expect(drawCalls.fill - fillBefore).toBeLessThanOrEqual(2);
    engine.dispose();
  });

  it("炸开途中且尚未完全显形时就开始建立连线", () => {
    const { engine } = createTestEngine();
    engine.setPageProgress(0.35);
    engine.update(1 / 60);

    expect(engine.getDebugSnapshot().morph).toBeLessThan(0.42);
    expect(engine.getDebugSnapshot().links).toBeGreaterThan(0);
    engine.dispose();
  });

  it("环境态下鼠标悬停向附近节点连线，移出后立即清除", () => {
    const { engine, drawCalls } = createTestEngine(12000);
    const clientX = 500;
    const clientY = 400;
    const density = Math.min(
      1.35,
      window.devicePixelRatio || 1,
      Math.sqrt(1_800_000 / (1024 * 768)),
    );
    const pointerCanvasX = 512 + (clientX - 512) * density;
    const pointerCanvasY = 384 + (clientY - 384) * density;
    const countPointerLinks = (): number =>
      drawCalls.segments.filter(
        (segment) =>
          Math.abs(segment.toX - pointerCanvasX) < 1e-6 &&
          Math.abs(segment.toY - pointerCanvasY) < 1e-6,
      ).length;

    engine.setPageProgress(1);
    engine.setPointerSample(clientX, clientY);
    engine.update(1 / 60);
    const hoverLinkCount = countPointerLinks();
    expect(hoverLinkCount).toBeGreaterThan(0);
    expect(hoverLinkCount).toBe(10);

    engine.clearPointer();
    engine.update(1 / 60);
    expect(countPointerLinks()).toBe(hoverLinkCount);
    engine.dispose();
  });

  it("首屏重绘只提交覆盖像素的局部脏矩形", () => {
    const { engine, drawCalls } = createTestEngine();
    const dirtyRect = drawCalls.dirtyRects[drawCalls.dirtyRects.length - 1];

    expect(dirtyRect).toBeDefined();
    if (!dirtyRect) return;
    expect(dirtyRect.width).toBeGreaterThan(0);
    expect(dirtyRect.height).toBeGreaterThan(0);
    expect(dirtyRect.width * dirtyRect.height).toBeLessThan(
      dirtyRect.canvasWidth * dirtyRect.canvasHeight,
    );
    engine.dispose();
  });

  it("首次入场时像素从屏幕中心喷涌落位，结束后回到静息路径", () => {
    const { engine, drawCalls } = createTestEngine(620, true);
    expect(engine.getDebugSnapshot().introActive).toBe(true);
    engine.update(1 / 60);
    const firstRect = drawCalls.dirtyRects[drawCalls.dirtyRects.length - 1]!;
    expect(firstRect.width).toBeGreaterThan(0);
    expect(firstRect.width).toBeLessThan(220);

    for (let frame = 0; frame < 180; frame += 1) {
      engine.update(1 / 60);
    }

    expect(engine.introActive).toBe(false);
    expect(engine.getDebugSnapshot().introActive).toBe(false);
    const settledRect = drawCalls.dirtyRects[drawCalls.dirtyRects.length - 1]!;
    expect(settledRect.width).toBeGreaterThan(firstRect.width * 3);
    engine.dispose();
  });

  it("未启用入场动画时直接呈现首屏字形", () => {
    const { engine } = createTestEngine();
    expect(engine.introActive).toBe(false);
    expect(engine.getDebugSnapshot().introActive).toBe(false);
    engine.dispose();
  });

  it("背景悬停静止指针时仍按约 60Hz 降频重绘", () => {
    const { engine, drawCalls } = createTestEngine(12000);
    engine.setPageProgress(1);

    for (let frame = 0; frame < 240; frame += 1) {
      engine.update(1 / 60);
    }

    engine.setPointerSample(500, 400);
    for (let frame = 0; frame < 160; frame += 1) {
      engine.update(1 / 120);
    }

    const clearBefore = drawCalls.clearRect;
    for (let frame = 0; frame < 120; frame += 1) {
      engine.update(1 / 120);
    }
    const renders = drawCalls.clearRect - clearBefore;

    expect(renders).toBeGreaterThan(35);
    expect(renders).toBeLessThan(90);
    engine.dispose();
  });
});
