import { clamp01, smoothstep } from "./types";

/** 对齐 PR #25 入场：粒子逐个延迟出现，从中央喷涌、旋绕扩张后再收回字形位置。 */
export interface IntroParticleParams {
  /** 喷涌主方向（弧度），围绕字形本来的极角做翼状扰动。 */
  introAngle: number;
  /** 喷涌到的最远距离（Slogan 坐标系）。 */
  introDistance: number;
  /** 出现前的延迟秒数，形成错峰喷涌。 */
  introLag: number;
  /** 扩张阶段的角速度偏移，制造旋转与翼展。 */
  introSpin: number;
  /** 距离呼吸的相位。 */
  introPhase: number;
}

export interface IntroSample {
  x: number;
  y: number;
  /** 粒子边长，单位为 Slogan 坐标系像素。 */
  sizeUnits: number;
  /** 延迟未到时为 false，本帧不绘制。 */
  visible: boolean;
}

/** 与 PR #25 一致的入场总时长（秒）。 */
export const INTRO_DURATION = 2.45;
/** 静息方块边长（Slogan 坐标系），与海报的 4.56 一致。 */
export const REST_SIZE_UNITS = 4.56;
export const INTRO_BASE_SIZE_UNITS = 4;

/**
 * 复现 PR #25 的入场轨迹：
 * 1. 每个粒子延迟 introLag 后从屏幕中央出现；
 * 2. 以 1 - exp(-3.6t) 快速喷涌到字形外侧，同时按 introSpin 旋绕并呼吸；
 * 3. 按 smoothstep 进度 mix 收回字形坐标，末段轻微过冲；
 * 4. 边长在喷涌时缩小、落位前回到静息大小。
 */
export const sampleIntro = (
  out: IntroSample,
  homeX: number,
  homeY: number,
  age: number,
  fluidQ: number,
  params: IntroParticleParams,
): void => {
  if (age >= INTRO_DURATION) {
    out.x = homeX;
    out.y = homeY;
    out.sizeUnits = REST_SIZE_UNITS;
    out.visible = true;
    return;
  }

  const elapsed = age - params.introLag;

  if (elapsed <= 0) {
    out.visible = false;
    return;
  }

  const outProgress = 1 - Math.exp(-3.6 * elapsed);
  const angle =
    params.introAngle + params.introSpin * (1.5 - outProgress) + 0.54 * (outProgress - 1);
  const distance =
    params.introDistance * outProgress * (1 + 0.09 * Math.sin(3.6 * elapsed + params.introPhase));
  const t = clamp01((elapsed - 0.29 - fluidQ * 0.21) / (0.96 + 0.26 * fluidQ));
  const mix = clamp01(
    smoothstep(0, 1, t) + 0.14 * Math.sin(Math.PI * t) * smoothstep(0, 1, (t - 0.48) * 3),
  );
  const outward = 1 - mix;

  out.x = distance * Math.cos(angle) * outward + homeX * mix;
  out.y = distance * Math.sin(angle) * outward + homeY * mix;
  out.sizeUnits =
    INTRO_BASE_SIZE_UNITS * (0.57 + 0.42 * fluidQ + (0.43 - 0.42 * fluidQ) * mix) +
    smoothstep(0, 1, (age - 1.12) / 0.74) * 0.56;
  out.visible = true;
};
