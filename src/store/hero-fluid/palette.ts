import type { HeroPalette, HeroRgb } from "./types";

const FALLBACK_ACCENT: HeroRgb = { r: 255, g: 150, b: 68 };
const FALLBACK_STAR: HeroRgb = { r: 188, g: 92, b: 42 };
const FALLBACK_LINE: HeroRgb = { r: 143, g: 73, b: 38 };
const FALLBACK_LIGHT: HeroRgb = { r: 255, g: 243, b: 222 };

export const mixRgb = (from: HeroRgb, to: HeroRgb, amount: number): HeroRgb => {
  const t = Math.min(1, Math.max(0, amount));

  return {
    r: Math.round(from.r + (to.r - from.r) * t),
    g: Math.round(from.g + (to.g - from.g) * t),
    b: Math.round(from.b + (to.b - from.b) * t),
  };
};

export const rgbToCss = (color: HeroRgb): string => {
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
};

const parseCssColor = (rawValue: string): HeroRgb | null => {
  const value = rawValue.trim();

  if (value.length === 0) {
    return null;
  }

  if (value.startsWith("#")) {
    const hex = value.slice(1);
    const expanded =
      hex.length === 3
        ? hex
            .split("")
            .map((part) => part + part)
            .join("")
        : hex;

    if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
      return null;
    }

    return {
      r: Number.parseInt(expanded.slice(0, 2), 16),
      g: Number.parseInt(expanded.slice(2, 4), 16),
      b: Number.parseInt(expanded.slice(4, 6), 16),
    };
  }

  const match = value.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/i,
  );

  if (!match) {
    return null;
  }

  const red = Number(match[1]);
  const green = Number(match[2]);
  const blue = Number(match[3]);

  if (![red, green, blue].every(Number.isFinite)) {
    return null;
  }

  return {
    r: Math.round(Math.min(255, Math.max(0, red))),
    g: Math.round(Math.min(255, Math.max(0, green))),
    b: Math.round(Math.min(255, Math.max(0, blue))),
  };
};

export const buildHeroPalette = (
  accent: HeroRgb,
  star: HeroRgb,
  line: HeroRgb,
  onOrange: HeroRgb = FALLBACK_LIGHT,
): HeroPalette => {
  return {
    accent,
    accentBright: mixRgb(accent, { r: 255, g: 245, b: 228 }, 0.42),
    accentShade: mixRgb(accent, { r: 112, g: 48, b: 10 }, 0.42),
    star,
    constellationLine: line,
    starOnOrange: onOrange,
    constellationLineOnOrange: onOrange,
  };
};

/** 从 App.vue 的主题变量读取颜色，像素流体画布与静态海报使用同一套矿物色。 */
export const readHeroPalette = (): HeroPalette => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return buildHeroPalette(FALLBACK_ACCENT, FALLBACK_STAR, FALLBACK_LINE);
  }

  const styles = window.getComputedStyle(document.documentElement);
  const accent = parseCssColor(styles.getPropertyValue("--accent")) ?? FALLBACK_ACCENT;
  const star = parseCssColor(styles.getPropertyValue("--hero-star")) ?? FALLBACK_STAR;
  const line = parseCssColor(styles.getPropertyValue("--hero-constellation-line")) ?? FALLBACK_LINE;
  const onOrange =
    parseCssColor(styles.getPropertyValue("--hero-star-on-orange")) ?? FALLBACK_LIGHT;

  return buildHeroPalette(accent, star, line, onOrange);
};
