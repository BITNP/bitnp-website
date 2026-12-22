import { describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import {
  INTRO_DURATION,
  REST_SIZE_UNITS,
  sampleIntro,
  type IntroParticleParams,
  type IntroSample,
} from "@/store/hero-fluid/intro";
import { useHeroFluidStore } from "@/store/heroFluid";

const burst: IntroParticleParams = {
  introAngle: 0,
  introDistance: 400,
  introLag: 0.05,
  introSpin: 0.4,
  introPhase: 0,
};

const sample = (age: number, params: IntroParticleParams = burst, q = 0.4): IntroSample => {
  const out: IntroSample = { x: 0, y: 0, sizeUnits: 0, visible: false };
  sampleIntro(out, 40, 0, age, q, params);
  return out;
};

describe("首屏像素喷涌入场（对齐 PR #25）", () => {
  it("延迟未到时粒子不出现", () => {
    expect(sample(0.02).visible).toBe(false);
    expect(sample(0.06).visible).toBe(true);
  });

  it("从屏幕中心出现，喷涌阶段越过最终位置后再收回字形", () => {
    const start = sample(0.0501);
    expect(start.visible).toBe(true);
    expect(Math.hypot(start.x, start.y)).toBeLessThan(1);

    const burstFrame = sample(0.4);
    expect(burstFrame.visible).toBe(true);
    expect(Math.abs(burstFrame.x)).toBeGreaterThan(120);
    expect(Math.hypot(burstFrame.x, burstFrame.y)).toBeGreaterThan(40 * 3);
    // 非零 spin 让喷涌轨迹偏离字形方向，形成旋转的翼状云。
    expect(Math.abs(burstFrame.y)).toBeGreaterThan(20);
  });

  it("结尾精确回到字形位置并恢复静息大小", () => {
    const end = sample(INTRO_DURATION);
    expect(end.visible).toBe(true);
    expect(end.x).toBe(40);
    expect(end.y).toBe(0);
    expect(end.sizeUnits).toBe(REST_SIZE_UNITS);
  });

  it("喷涌初期粒子缩小，落位前逐步长回静息尺寸", () => {
    const early = sample(0.09, burst, 0.4);
    const settled = sample(INTRO_DURATION - 0.01, burst, 0.4);
    expect(early.sizeUnits).toBeLessThan(REST_SIZE_UNITS);
    expect(settled.sizeUnits).toBeGreaterThan(early.sizeUnits);
    expect(settled.sizeUnits).toBeCloseTo(REST_SIZE_UNITS, 5);
  });

  it("不同延迟的粒子错峰喷涌", () => {
    const earlyParticle = sample(0.2, { ...burst, introLag: 0 });
    const lateParticle = sample(0.2, { ...burst, introLag: 0.4 });
    expect(earlyParticle.visible).toBe(true);
    expect(lateParticle.visible).toBe(false);
  });

  it("每次页面加载只消费一次入场机会", () => {
    setActivePinia(createPinia());
    const store = useHeroFluidStore();
    expect(store.introPlayed).toBe(false);
    expect(store.consumeIntro()).toBe(true);
    expect(store.consumeIntro()).toBe(false);
    expect(store.introPlayed).toBe(true);
  });
});
