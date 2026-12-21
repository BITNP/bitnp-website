import { describe, expect, it } from "vitest";
import { HeroFluidEngine } from "@/store/hero-fluid/engine";
import { buildHeroPalette } from "@/store/hero-fluid/palette";
import {
  PIXEL_MASK_HEIGHT,
  PIXEL_MASK_WIDTH,
  PIXEL_NODE_STRIDE,
  createPixelParticles,
} from "@/store/hero-fluid/pixels";

const makeMask = (pixelCount: number): Uint8Array => {
  const mask = new Uint8Array(PIXEL_MASK_WIDTH * PIXEL_MASK_HEIGHT);

  for (let index = 0; index < pixelCount; index += 1) {
    mask[index] = 1;
  }

  return mask;
};

const createContext = () => {
  const drawCalls = { putImageData: 0, stroke: 0 };
  const context = {
    createImageData: (width: number, height: number): ImageData => ({
      data: new Uint8ClampedArray(width * height * 4),
      width,
      height,
      colorSpace: "srgb",
    }),
    putImageData: (): void => {
      drawCalls.putImageData += 1;
    },
    save: (): void => {},
    restore: (): void => {},
    beginPath: (): void => {},
    moveTo: (): void => {},
    lineTo: (): void => {},
    stroke: (): void => {
      drawCalls.stroke += 1;
    },
    lineCap: "butt",
    lineJoin: "miter",
    lineWidth: 1,
    strokeStyle: "",
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;

  return { context, drawCalls };
};

describe("HeroFluidEngine 分组星座", () => {
  it("按六像素一组创建节点并在炸开过程中正常渲染", () => {
    const particles = createPixelParticles(makeMask(620));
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
    });

    expect(engine.getDebugSnapshot()).toMatchObject({
      particles: 620,
      nodes: Math.ceil(620 / PIXEL_NODE_STRIDE),
      solver: "TS",
    });
    expect(engine.getDebugSnapshot().nodes).toBe(Math.ceil(Math.ceil(620 / 2) / 3));

    engine.setPageProgress(0.3);
    engine.update(1 / 60);
    expect(drawCalls.putImageData).toBeGreaterThan(1);
    engine.dispose();
  });
});
