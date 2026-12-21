import { describe, expect, it } from "vitest";
import { buildHeroPalette } from "@/store/hero-fluid/palette";
import {
  PIXEL_MASK_HEIGHT,
  PIXEL_MASK_WIDTH,
  createPixelParticles,
  createPixelPosterDataUrl,
  createPixelPosterSvg,
} from "@/store/hero-fluid/pixels";

const makeMask = (indices: number[]): Uint8Array => {
  const mask = new Uint8Array(PIXEL_MASK_WIDTH * PIXEL_MASK_HEIGHT);
  for (const index of indices) mask[index] = 1;
  return mask;
};

describe("像素采样与成对星座节点", () => {
  it("每两个像素共享一个目标、轨道与节点大小，但各自拥有不同的飞行弧线", () => {
    const mask = makeMask([0, 1, 2, 3, 300, 301]);
    const particles = createPixelParticles(mask);
    expect(particles.length).toBe(6);
    expect(particles[0]!.ambientNormX).toBe(particles[1]!.ambientNormX);
    expect(particles[0]!.ambientNormY).toBe(particles[1]!.ambientNormY);
    expect(particles[0]!.orbitOmega).toBe(particles[1]!.orbitOmega);
    expect(particles[0]!.nodeSizeNorm).toBe(particles[1]!.nodeSizeNorm);
    expect(particles[0]!.orbitAmplitudeNorm).toBeGreaterThan(0.015);
    expect(particles[4]!.ambientNormX).not.toBe(particles[0]!.ambientNormX);
    expect(particles[0]!.flightAngle).not.toBe(particles[1]!.flightAngle);
    expect(createPixelParticles(mask)[0]).toEqual(particles[0]);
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
