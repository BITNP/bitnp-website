import { describe, expect, it } from "vitest";
import {
  ConstellationField,
  getLinkGlobalVisibility,
  type ConstellationConfig,
  type ConstellationLinkSnapshot,
} from "@/store/hero-fluid/constellations";

const makeConfig = (overrides: Partial<ConstellationConfig> = {}): ConstellationConfig => ({
  linkDistance: 70,
  maxDegree: 3,
  maxEdges: 80,
  attemptsPerTick: 300,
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

describe("星座邻居网状连线", () => {
  it("在连接距离内织出复杂网状结构，并遵守度数与边数上限", () => {
    const positions = makeGrid(8, 5, 25);
    const field = new ConstellationField(positions.count, 500, 400, makeConfig(), 77);
    run(field, positions.x, positions.y, 20);
    const links = field.snapshot();

    expect(links.length).toBeGreaterThan(positions.count);
    expect(links.length).toBeLessThanOrEqual(80);

    for (const link of links) {
      expect(link.a).not.toBe(link.b);
      expect(link.distance).toBeLessThanOrEqual(70 * 0.96);
      expect(link.opacity).toBeGreaterThan(0);
    }

    expect(
      new Set(links.map((link) => [Math.min(link.a, link.b), Math.max(link.a, link.b)].join(":")))
        .size,
    ).toBe(links.length);
    expect(Math.max(...degreeMap(links, positions.count))).toBeLessThanOrEqual(3);

    const nearest = links.reduce((best, link) => (link.distance < best.distance ? link : best));
    const farthest = links.reduce((worst, link) => (link.distance > worst.distance ? link : worst));
    expect(nearest.opacity).toBeGreaterThan(farthest.opacity);

    const outputPositions = new Float32Array(80 * 6);
    const outputAlphas = new Float32Array(80 * 2);
    const written = field.writeVertices(outputPositions, outputAlphas, 80, 1);
    expect(written).toBe(links.length);
    expect(outputAlphas[0]).toBeGreaterThan(0);
  });

  it("近距离邻居直接相连，超过连接距离不连，炸开途中可提前布线，回收阶段不生成", () => {
    const nearX = new Float64Array([-10, 10]);
    const nearY = new Float64Array([0, 0]);
    const near = new ConstellationField(2, 500, 400, makeConfig(), 11);
    run(near, nearX, nearY, 10);
    expect(near.activeCount).toBe(1);

    const farX = new Float64Array([-120, 120]);
    const farY = new Float64Array([0, 0]);
    const far = new ConstellationField(2, 500, 400, makeConfig(), 11);
    run(far, farX, farY, 10);
    expect(far.activeCount).toBe(0);

    const positions = makeGrid(4, 3, 25);
    const formed = new ConstellationField(positions.count, 500, 400, makeConfig(), 12);
    run(formed, positions.x, positions.y, 20, 0.1, true);
    expect(formed.activeCount).toBeGreaterThan(0);
    const hiddenPositions = new Float32Array(80 * 6);
    const hiddenAlphas = new Float32Array(80 * 2);
    expect(formed.writeVertices(hiddenPositions, hiddenAlphas, 80, 0.1)).toBe(0);

    const gathering = new ConstellationField(positions.count, 500, 400, makeConfig(), 12);
    run(gathering, positions.x, positions.y, 20, 1, false);
    expect(gathering.activeCount).toBe(0);
  });

  it("新连线直接以完整透明度进入保持态，不播放入场淡入", () => {
    const nearX = new Float64Array([-10, 10]);
    const nearY = new Float64Array([0, 0]);
    const field = new ConstellationField(2, 500, 400, makeConfig(), 11);
    field.update(nearX, nearY, 0.05, 1, true);
    const links = field.snapshot();

    expect(links).toHaveLength(1);
    expect(links[0]!.phase).toBe("hold");
    expect(links[0]!.opacity).toBeGreaterThan(0.4);
  });

  it("回程关闭新连线后先淡出再移除，字形凝实时不残留连接", () => {
    const positions = makeGrid(5, 4, 25);
    const config = makeConfig({ maxEdges: 40 });
    const field = new ConstellationField(positions.count, 500, 400, config, 21);
    run(field, positions.x, positions.y, 20);
    expect(field.activeCount).toBeGreaterThan(0);

    field.update(positions.x, positions.y, 0.05, 1, false);
    expect(field.activeCount).toBeGreaterThan(0);

    const positionsBuffer = new Float32Array(40 * 6);
    const alphasBuffer = new Float32Array(40 * 2);
    expect(field.writeVertices(positionsBuffer, alphasBuffer, 40, 0.25)).toBe(0);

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
