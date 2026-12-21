import { describe, expect, it } from "vitest";
import {
  ConstellationField,
  getLinkGlobalVisibility,
  type ConstellationConfig,
  type ConstellationLinkSnapshot,
} from "@/store/hero-fluid/constellations";

const makeConfig = (overrides: Partial<ConstellationConfig> = {}): ConstellationConfig => ({
  minGap: 30,
  maxGap: 100,
  maxDegree: 2,
  maxEdges: 24,
  attemptsPerTick: 24,
  generationInterval: 0.05,
  createChance: 1,
  ...overrides,
});

const makeGrid = (columns: number, rows: number, spacing: number) => {
  const x = new Float64Array(columns * rows);
  const y = new Float64Array(columns * rows);

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = column + row * columns;
      x[index] = (column - (columns - 1) / 2) * spacing;
      y[index] = (row - (rows - 1) / 2) * spacing;
    }
  }

  return { x, y, count: columns * rows };
};

const run = (
  field: ConstellationField,
  x: Float64Array,
  y: Float64Array,
  frames: number,
  morph = 1,
  allowCreation = true,
): void => {
  for (let frame = 0; frame < frames; frame += 1) {
    field.update(x, y, 0.05, morph, allowCreation);
  }
};

const degreeMap = (links: ConstellationLinkSnapshot[], count: number): number[] => {
  const degree = Array.from({ length: count }, () => 0);

  for (const link of links) {
    degree[link.a] = (degree[link.a] ?? 0) + 1;
    degree[link.b] = (degree[link.b] ?? 0) + 1;
  }

  return degree;
};

describe("星座连线间距带与生命周期", () => {
  it("只连接落在最小与最大距离之间的稀疏粒子，并尊重连接度上限", () => {
    const positions = makeGrid(6, 4, 46);
    const field = new ConstellationField(positions.count, 500, 400, makeConfig(), 77);
    run(field, positions.x, positions.y, 20);
    const links = field.snapshot();

    expect(links.length).toBeGreaterThan(3);
    expect(links.length).toBeLessThanOrEqual(24);

    for (const link of links) {
      expect(link.a).not.toBe(link.b);
      expect(link.distance).toBeGreaterThanOrEqual(30);
      expect(link.distance).toBeLessThanOrEqual(100);
      expect(link.opacity).toBeGreaterThan(0);
    }

    expect(
      new Set(links.map((link) => [Math.min(link.a, link.b), Math.max(link.a, link.b)].join(":")))
        .size,
    ).toBe(links.length);
    expect(Math.max(...degreeMap(links, positions.count))).toBeLessThanOrEqual(2);

    const outputPositions = new Float32Array(24 * 6);
    const outputAlphas = new Float32Array(24 * 2);
    const written = field.writeVertices(outputPositions, outputAlphas, 24, 1);
    expect(written).toBe(links.length);
    expect(outputAlphas[0]).toBeGreaterThan(0);
  });

  it("过近或过远都不成边，凝成阶段和回收阶段不生成新连线", () => {
    const tooCloseX = new Float64Array([-10, 10]);
    const tooCloseY = new Float64Array([0, 0]);
    const tooClose = new ConstellationField(2, 500, 400, makeConfig(), 11);
    run(tooClose, tooCloseX, tooCloseY, 30);
    expect(tooClose.activeCount).toBe(0);

    const tooFarX = new Float64Array([-120, 120]);
    const tooFarY = new Float64Array([0, 0]);
    const tooFar = new ConstellationField(2, 500, 400, makeConfig(), 11);
    run(tooFar, tooFarX, tooFarY, 30);
    expect(tooFar.activeCount).toBe(0);

    const positions = makeGrid(4, 3, 48);
    const formed = new ConstellationField(positions.count, 500, 400, makeConfig(), 12);
    run(formed, positions.x, positions.y, 20, 0.1, true);
    expect(formed.activeCount).toBe(0);

    const gathering = new ConstellationField(positions.count, 500, 400, makeConfig(), 12);
    run(gathering, positions.x, positions.y, 20, 1, false);
    expect(gathering.activeCount).toBe(0);
  });

  it("回程关闭新连线后先淡出再移除，字形凝实时不残留连接", () => {
    const positions = makeGrid(5, 4, 46);
    const field = new ConstellationField(positions.count, 500, 400, makeConfig(), 21);
    run(field, positions.x, positions.y, 20);
    expect(field.activeCount).toBeGreaterThan(0);

    field.update(positions.x, positions.y, 0.05, 1, false);
    expect(field.activeCount).toBeGreaterThan(0);

    const positionsBuffer = new Float32Array(24 * 6);
    const alphasBuffer = new Float32Array(24 * 2);
    expect(field.writeVertices(positionsBuffer, alphasBuffer, 24, 0.25)).toBe(0);

    run(field, positions.x, positions.y, 16, 1, false);
    expect(field.activeCount).toBe(0);
  });

  it("显隐系数随粒子疏散单调升高，在字形态和归位末段归零", () => {
    expect(getLinkGlobalVisibility(0)).toBe(0);
    expect(getLinkGlobalVisibility(0.28)).toBe(0);
    expect(getLinkGlobalVisibility(0.5)).toBeGreaterThan(0);
    expect(getLinkGlobalVisibility(1)).toBe(1);
    expect(getLinkGlobalVisibility(0.6)).toBeGreaterThan(getLinkGlobalVisibility(0.5));
  });
});
