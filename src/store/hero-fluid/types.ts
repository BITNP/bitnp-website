export type HeroQualityTier = "high" | "medium" | "low";

export interface HeroQualityBudget {
  densityCap: number;
  linkAttempts: number;
}

export const HERO_QUALITY_BUDGETS: Record<HeroQualityTier, HeroQualityBudget> = {
  high: { densityCap: 1.35, linkAttempts: 900 },
  medium: { densityCap: 1.35, linkAttempts: 640 },
  low: { densityCap: 1.35, linkAttempts: 420 },
};

export const QUALITY_TIER_ORDER: readonly HeroQualityTier[] = ["high", "medium", "low"];

export interface HeroRgb {
  r: number;
  g: number;
  b: number;
}

export interface HeroPalette {
  accent: HeroRgb;
  accentBright: HeroRgb;
  accentShade: HeroRgb;
  star: HeroRgb;
  constellationLine: HeroRgb;
  starOnOrange: HeroRgb;
  constellationLineOnOrange: HeroRgb;
}

export const clamp = (value: number, min: number, max: number): number => {
  return Math.min(max, Math.max(min, value));
};

export const clamp01 = (value: number): number => clamp(value, 0, 1);

export const lerp = (from: number, to: number, amount: number): number => {
  return from + (to - from) * amount;
};

export const smoothstep = (edge0: number, edge1: number, value: number): number => {
  if (edge1 <= edge0) {
    return value >= edge1 ? 1 : 0;
  }

  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

export const createSeededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;

  return (): number => {
    state += 0x6d2b79f5;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

export const getInitialQualityTier = (
  viewportWidth: number,
  viewportHeight: number,
  coarsePointer: boolean,
): HeroQualityTier => {
  const shortSide = Math.min(viewportWidth, viewportHeight);
  const longSide = Math.max(viewportWidth, viewportHeight);

  if (coarsePointer || shortSide < 560 || longSide < 820) {
    return "low";
  }

  if (shortSide < 760 || longSide < 1220) {
    return "medium";
  }

  return "high";
};

export const nextQualityTier = (tier: HeroQualityTier): HeroQualityTier | null => {
  const index = QUALITY_TIER_ORDER.indexOf(tier);
  const next = QUALITY_TIER_ORDER[index + 1];
  return next ?? null;
};
