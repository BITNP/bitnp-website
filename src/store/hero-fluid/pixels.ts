import { rgbToCss } from "./palette";
import type { IntroParticleParams } from "./intro";
import { createSeededRandom, type HeroPalette } from "./types";

export const PIXEL_MASK_WIDTH = 280;
export const PIXEL_MASK_HEIGHT = 138;
export const PIXEL_PITCH = 4;
export const SLOGAN_REFERENCE_WIDTH = 1120;
/** 每组共享一个星座节点的采样像素数。 */
export const PIXEL_NODE_STRIDE = 48;

const R2_X = 0.7548776662466927;
const R2_Y = 0.5698402909980532;
const fraction = (value: number): number => value - Math.floor(value);

export interface PixelParticle extends IntroParticleParams {
  /** 自身在 Slogan 采样网格中的位置。 */
  homeX: number;
  homeY: number;
  /** 所在星座节点的背景目标与缓慢飘动参数（同组像素共享）。 */
  ambientNormX: number;
  ambientNormY: number;
  orbitAmplitudeNorm: number;
  orbitOmega: number;
  orbitPhase: number;
  nodeSizeNorm: number;
  /** 像素炸开时的弧线控制点方向、长度与速度错峰。 */
  flightAngle: number;
  flightDistance: number;
  flightRate: number;
  /** 参考粒子运动的个体差异系数、初始慢摆与相位。 */
  fluidQ: number;
  driftX: number;
  driftY: number;
}

export interface PixelMaskResult {
  mask: Uint8Array;
  count: number;
}

type SharedNodeFields = Pick<
  PixelParticle,
  | "ambientNormX"
  | "ambientNormY"
  | "orbitAmplitudeNorm"
  | "orbitOmega"
  | "orbitPhase"
  | "nodeSizeNorm"
>;

export const countMaskPixels = (mask: Uint8Array): number => {
  let count = 0;

  for (const value of mask) {
    count += value ? 1 : 0;
  }

  return count;
};

const loadImage = (source: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Failed to load slogan artwork."));
    image.src = source;
  });
};

/** 从项目现有 SVG 自行采样，不依赖外部生成的掩码文件。 */
export const rasterizeSloganMask = async (source: string): Promise<PixelMaskResult> => {
  const image = await loadImage(source);
  const canvas = document.createElement("canvas");
  canvas.width = PIXEL_MASK_WIDTH;
  canvas.height = PIXEL_MASK_HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (!context) {
    throw new Error("2D canvas is unavailable for slogan sampling.");
  }

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const mask = new Uint8Array(PIXEL_MASK_WIDTH * PIXEL_MASK_HEIGHT);
  let count = 0;

  for (let index = 0; index < mask.length; index += 1) {
    if ((rgba[index * 4 + 3] ?? 0) >= 112) {
      mask[index] = 1;
      count += 1;
    }
  }

  return { mask, count };
};

export const getConstellationNodeCount = (particleCount: number): number => {
  return Math.ceil(particleCount / PIXEL_NODE_STRIDE);
};

/** 每组采样像素共享一个星座节点；飘动目标用低差异序列铺满全屏并持续缓慢移动。 */
export const createPixelParticles = (mask: Uint8Array): PixelParticle[] => {
  const random = createSeededRandom(0x26122026);
  const particles: PixelParticle[] = [];
  let nodeIndex = -1;

  for (let row = 0; row < PIXEL_MASK_HEIGHT; row += 1) {
    for (let column = 0; column < PIXEL_MASK_WIDTH; column += 1) {
      if (!mask[row * PIXEL_MASK_WIDTH + column]) {
        continue;
      }

      const particleIndex = particles.length;
      const groupLeaderIndex = particleIndex - (particleIndex % PIXEL_NODE_STRIDE);
      let leader: SharedNodeFields | undefined;

      if (particleIndex % PIXEL_NODE_STRIDE === 0) {
        nodeIndex += 1;
        const normX =
          0.03 + 0.94 * fraction(0.5 + (nodeIndex + 1) * R2_X + (random() - 0.5) * 0.06);
        const normY =
          0.045 + 0.91 * fraction(0.5 + (nodeIndex + 1) * R2_Y + (random() - 0.5) * 0.06);
        leader = {
          ambientNormX: normX,
          ambientNormY: normY,
          orbitAmplitudeNorm: 0.018 + random() * 0.045,
          orbitOmega: (random() < 0.5 ? -1 : 1) * (0.16 + random() * 0.42),
          orbitPhase: random() * Math.PI * 2,
          nodeSizeNorm: random(),
        };
      } else {
        // 同组像素共享同一目标、轨道与节点大小，最终合成一个星座点。
        leader = particles[groupLeaderIndex];
      }

      if (!leader) {
        continue;
      }

      const homeX = (column - 139.5) * PIXEL_PITCH;
      const homeY = (row - 68.5) * PIXEL_PITCH;
      const radial = Math.atan2(homeY, homeX);
      const flightAngle = radial + (random() - 0.5) * 1.65;
      const radius = Math.hypot(homeX, homeY);
      // 与 PR #25 一致的翼状扰动：让喷涌方向、距离、延迟和旋转围绕字形有节奏地变化。
      const wing =
        Math.sin(7 * radial + radius * 0.013) + 0.55 * Math.cos(11 * radial - radius * 0.019);
      const introAngle = radial + 0.24 * wing + 0.27 * (random() - 0.5);
      const introDistance = 76 + radius * 0.74 + random() * 125 + 22 * wing;
      const introLag = random() * 0.32 + 0.055 * (1 + wing * 0.6);
      const introSpin = 0.34 * wing + 0.34 * (random() - 0.5);
      const introPhase = random() * Math.PI * 2;

      particles.push({
        homeX,
        homeY,
        ambientNormX: leader.ambientNormX,
        ambientNormY: leader.ambientNormY,
        orbitAmplitudeNorm: leader.orbitAmplitudeNorm,
        orbitOmega: leader.orbitOmega,
        orbitPhase: leader.orbitPhase,
        nodeSizeNorm: leader.nodeSizeNorm,
        flightAngle,
        flightDistance: 75 + radius * 0.35 + random() * 145,
        // 不早于主体散开，保证星座视图里每组像素全部收敛到同一节点。
        flightRate: 1 + random() * 0.22,
        fluidQ: random(),
        driftX: Math.fround(1.65 * Math.sin(random() * Math.PI * 2)),
        driftY: Math.fround(1.65 * Math.cos(random() * Math.PI * 2)),
        introAngle,
        introDistance,
        introLag,
        introSpin,
        introPhase,
      });
    }
  }

  return particles;
};

export const createPixelPosterSvg = (palette: HeroPalette, mask: Uint8Array): string => {
  const half = 2.28;
  const commands: string[] = [];

  for (let row = 0; row < PIXEL_MASK_HEIGHT; row += 1) {
    const y = (row - 68.5) * PIXEL_PITCH - half;

    for (let column = 0; column < PIXEL_MASK_WIDTH; column += 1) {
      if (!mask[row * PIXEL_MASK_WIDTH + column]) {
        continue;
      }

      const x = (column - 139.5) * PIXEL_PITCH - half;
      commands.push(`M${x.toFixed(2)} ${y.toFixed(2)}h4.56v4.56h-4.56z`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-561 -277 1122 554" shape-rendering="crispEdges"><path fill="${rgbToCss(palette.accent)}" d="${commands.join("")}"/></svg>`;
};

export const createPixelPosterDataUrl = (palette: HeroPalette, mask: Uint8Array): string => {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(createPixelPosterSvg(palette, mask))}`;
};
