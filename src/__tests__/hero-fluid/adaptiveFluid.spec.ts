import { describe, expect, it } from "vitest";
import { AdaptivePixelFluid, type AdaptivePoint } from "@/store/hero-fluid/adaptiveFluid";

const makePoints = (): AdaptivePoint[] => {
  const points: AdaptivePoint[] = [];
  let i = 0;
  for (let y = -100; y <= 100; y += 20)
    for (let x = -280; x <= 280; x += 40) {
      const q = (i * 0.37 + 0.13) % 1;
      const phase = i * 0.73;
      points.push({
        x,
        y,
        q,
        driftX: Math.fround(1.65 * Math.sin(phase)),
        driftY: Math.fround(1.65 * Math.cos(phase)),
      });
      i += 1;
    }
  return points;
};

describe("参考自适应水流求解器的 TypeScript 移植", () => {
  it("在两次笔划与多轮网格重建后复现参考输出的节点位置与活跃单元数", () => {
    const flow = new AdaptivePixelFluid(makePoints());
    const snapshot = () => ({
      cells: flow.activeCells,
      samples: [0, 60, 134].map((j) => [
        Number(flow.x[j]!.toFixed(5)),
        Number(flow.y[j]!.toFixed(5)),
      ]),
    });
    flow.addStroke(-320, -40, 320, 70, 1 / 60);
    for (let i = 0; i < 12; i += 1) flow.step(1 / 120);
    const first = snapshot();
    expect(first.cells).toBe(2596);
    expect(first.samples[0]![0]).toBeCloseTo(-303.30151, 2);
    expect(first.samples[0]![1]).toBeCloseTo(-88.67838, 2);
    expect(first.samples[1]![0]).toBeCloseTo(-202.81888, 2);
    expect(first.samples[1]![1]).toBeCloseTo(-6.98071, 2);
    expect(first.samples[2]![0]).toBeCloseTo(317.35614, 2);
    expect(first.samples[2]![1]).toBeCloseTo(43.10663, 2);
    for (let i = 0; i < 20; i += 1) flow.step(1 / 120);
    expect(flow.activeCells).toBe(1608);
    flow.addStroke(300, 90, -260, -90, 1 / 60);
    for (let i = 0; i < 18; i += 1) flow.step(1 / 120);
    expect(flow.activeCells).toBe(2503);
    for (let i = 0; i < 90; i += 1) flow.step(1 / 120);
    expect(flow.activeCells).toBe(431);
    expect(flow.x[0]).toBeCloseTo(-311.16782, 2);
    expect(flow.y[0]).toBeCloseTo(-94.57746, 2);
    expect(flow.x[60]).toBeCloseTo(-187.96913, 2);
    expect(flow.y[60]).toBeCloseTo(-9.85475, 2);
    expect(flow.x[134]).toBeCloseTo(310.79059, 2);
    expect(flow.y[134]).toBeCloseTo(46.93142, 2);
  });
});
