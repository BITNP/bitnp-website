import { describe, expect, it } from "vitest";
import {
  HERO_DISSOLVE_END,
  MorphTimeline,
  SnapMotion,
  chooseSnapTarget,
  easeExplode,
  easePageSlide,
  getPageTurnVisualState,
  isAmbientPointerPhase,
  isHeroPointerPhase,
} from "@/store/hero-fluid/pageTurn";

describe("非线性翻页视觉状态", () => {
  it("首尾无位移，中段呈强非线性且不发生回弹", () => {
    const height = 900;
    expect(getPageTurnVisualState(0, height)).toMatchObject({
      pageEase: 0,
      pageShiftPx: 0,
      matrixOpacity: 1,
    });
    expect(getPageTurnVisualState(1, height)).toMatchObject({
      pageEase: 1,
      pageShiftPx: 0,
      matrixOpacity: 0,
    });

    const quarter = getPageTurnVisualState(0.25, height);
    const threeQuarters = getPageTurnVisualState(0.75, height);
    expect(quarter.pageEase).toBeCloseTo(easePageSlide(0.25), 6);
    expect(quarter.pageEase).toBeGreaterThan(0.25);
    expect(quarter.pageShiftPx).toBeLessThan(0);
    expect(threeQuarters.pageShiftPx).toBeLessThan(0);

    let previousEase = 0;
    for (let step = 1; step <= 100; step += 1) {
      const ease = easePageSlide(step / 100);
      expect(ease).toBeGreaterThanOrEqual(previousEase);
      expect(ease).toBeLessThanOrEqual(1);
      previousEase = ease;
    }
  });

  it("只有端点稳定态才允许鼠标施力", () => {
    expect(isHeroPointerPhase(0)).toBe(true);
    expect(isHeroPointerPhase(0.05)).toBe(false);
    expect(isAmbientPointerPhase(1)).toBe(true);
    expect(isAmbientPointerPhase(0.95)).toBe(false);
    expect(isHeroPointerPhase(0.5)).toBe(false);
  });
});

describe("MorphTimeline 炸开与凝实", () => {
  it("粒子炸开位移遵循 cubic-bezier(0.4, 0, 0.2, 1)", () => {
    expect(easeExplode(0)).toBe(0);
    expect(easeExplode(1)).toBe(1);
    expect(easeExplode(0.1)).toBeCloseTo(0.02586, 3);
    expect(easeExplode(0.25)).toBeCloseTo(0.23659, 3);
    expect(easeExplode(0.5)).toBeCloseTo(0.77556, 3);
    expect(easeExplode(0.75)).toBeCloseTo(0.95937, 3);

    let previous = 0;

    for (let step = 1; step <= 100; step += 1) {
      const value = easeExplode(step / 100);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }

    expect(easeExplode(0.5) - easeExplode(0.4)).toBeGreaterThan(easeExplode(0.1) - easeExplode(0));
    expect(easeExplode(1) - easeExplode(0.9)).toBeLessThan(easeExplode(0.5) - easeExplode(0.4));

    const timeline = new MorphTimeline(0);
    expect(timeline.getTarget(HERO_DISSOLVE_END * 0.25, 1)).toBeCloseTo(0.25, 6);
    expect(timeline.getTarget(HERO_DISSOLVE_END * 0.5, 1)).toBeCloseTo(0.5, 6);
  });

  it("去程在 HERO_DISSOLVE_END 前基本散开并最终到达 1", () => {
    const timeline = new MorphTimeline(0);
    let p = 0;
    let reachedAt = Number.NaN;

    for (let frame = 0; frame < 100; frame += 1) {
      p = Math.min(1, frame / 60);
      const q = timeline.update(p, 1 / 60, 1);

      if (Number.isNaN(reachedAt) && p >= HERO_DISSOLVE_END && q > 0.95) {
        reachedAt = p;
      }
    }

    timeline.update(1, 1 / 60, 1);
    expect(reachedAt).toBeLessThanOrEqual(HERO_DISSOLVE_END + 0.08);
    expect(timeline.value).toBe(1);
  });

  it("回程一离开终点就立即凝实，并在落点前回到 0", () => {
    const timeline = new MorphTimeline(1);
    expect(timeline.value).toBe(1);
    const afterFirstStep = timeline.update(0.95, 1 / 60, -1);
    expect(afterFirstStep).toBeLessThan(1);

    let q = afterFirstStep;

    for (let frame = 2; frame <= 60; frame += 1) {
      const p = Math.max(0, 1 - frame / 60);
      q = timeline.update(p, 1 / 60, -1);
    }

    expect(q).toBe(0);
  });

  it("中途反向时形态连续下降而不是跳变", () => {
    const timeline = new MorphTimeline(0.45);
    const before = timeline.value;
    const reverse = timeline.update(0.44, 1 / 60, -1);
    expect(reverse).toBeLessThan(before);
    expect(before - reverse).toBeLessThan(0.25);
  });
});

describe("SnapMotion 临界阻尼吸附", () => {
  it("从中间位置单调回到目标，无过冲且在时限内结束", () => {
    const up = new SnapMotion(0.42, 1);
    let previous = up.progress;
    const previousVelocity = 0;

    for (let frame = 0; frame < 48; frame += 1) {
      const value = up.step(1 / 60);
      expect(value).toBeGreaterThanOrEqual(previous);
      expect(value).toBeLessThanOrEqual(1);
      previous = value;
    }

    expect(up.done).toBe(false);

    for (let frame = 48; frame < 72; frame += 1) {
      up.step(1 / 60);
    }

    expect(up.done).toBe(true);
    expect(up.progress).toBe(1);
    expect(previousVelocity).toBeLessThanOrEqual(0);

    const down = new SnapMotion(0.72, 0);
    let previousDown = 0.72;

    for (let frame = 0; frame < 72; frame += 1) {
      const value = down.step(1 / 60);
      expect(value).toBeLessThanOrEqual(previousDown);
      expect(value).toBeGreaterThanOrEqual(0);
      previousDown = value;
    }

    expect(down.done).toBe(true);
    expect(down.progress).toBe(0);
  });

  it("低速看最近端，明确甩动看方向", () => {
    expect(chooseSnapTarget(0.2, 0.1)).toBe(0);
    expect(chooseSnapTarget(0.8, 0.1)).toBe(1);
    expect(chooseSnapTarget(0.2, 0.8)).toBe(1);
    expect(chooseSnapTarget(0.8, -0.8)).toBe(0);
  });
});
