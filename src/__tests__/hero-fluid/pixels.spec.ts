import { describe, expect, it } from "vitest";
import { buildHeroPalette } from "@/store/hero-fluid/palette";
import {
  PIXEL_NODE_STRIDE,
  PIXEL_MASK_HEIGHT,
  PIXEL_MASK_WIDTH,
  createPixelParticles,
  createPixelPosterDataUrl,
  createPixelPosterSvg,
  getConstellationNodeCount,
} from "@/store/hero-fluid/pixels";

const makeMask = (indices: number[]): Uint8Array => {
  const mask = new Uint8Array(PIXEL_MASK_WIDTH * PIXEL_MASK_HEIGHT);
  for (const index of indices) mask[index] = 1;
  return mask;
};

describe("像素采样与分组星座节点", () => {
  it("每四十八个像素共享一个目标、轨道与节点大小，但各自拥有不同的飞行弧线", () => {
    const mask = makeMask(Array.from({ length: 49 }, (_, index) => index));
    const particles = createPixelParticles(mask);
    expect(PIXEL_NODE_STRIDE).toBe(48);
    expect(particles.length).toBe(49);

    for (let index = 1; index < PIXEL_NODE_STRIDE; index += 1) {
      expect(particles[index]!.ambientNormX).toBe(particles[0]!.ambientNormX);
      expect(particles[index]!.ambientNormY).toBe(particles[0]!.ambientNormY);
      expect(particles[index]!.orbitOmega).toBe(particles[0]!.orbitOmega);
      expect(particles[index]!.nodeSizeNorm).toBe(particles[0]!.nodeSizeNorm);
      expect(particles[index]!.flightAngle).not.toBe(particles[0]!.flightAngle);
      expect(particles[index]!.flightRate).toBeGreaterThanOrEqual(1);
    }

    expect(particles[0]!.orbitAmplitudeNorm).toBeGreaterThan(0.015);
    expect(particles[48]!.ambientNormX).not.toBe(particles[0]!.ambientNormX);
    expect(createPixelParticles(mask)[0]).toEqual(particles[0]);
  });

  it("9520 个像素按四十八像素分组生成 199 个星座节点", () => {
    expect(getConstellationNodeCount(9520)).toBe(199);
    expect(PIXEL_NODE_STRIDE).toBe(48);
  });

  it("静态海报是由同一份 SVG 采样掩码生成的橙色像素 SVG", () => {
    const palette = buildHeroPalette(
      { r: 255, g: 150, b: 68 },
      { r: 172, g: 70, b: 20 },
      { r: 112, g: 45, b: 14 },
      { r: 255, g: 244, b: 224 },
    );
    expect(palette.starOnOrange).toEqual({ r: 255, g: 244, b: 224 });
    const svg = createPixelPosterSvg(palette, makeMask([0, 1, 2]));
    expect(svg).toContain("rgb(255, 150, 68)");
    expect(svg).not.toContain("<script");
    expect(createPixelPosterDataUrl(palette, makeMask([0]))).toMatch(
      /^data:image\/svg\+xml;charset=utf-8,/,
    );
  });
});
