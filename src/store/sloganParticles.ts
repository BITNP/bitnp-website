import maskData from "./slogan-water/mask.txt?raw";
import {
  clamp,
  createSloganWater,
  smooth,
  type WaterSolver,
  type SloganPoint,
} from "./sloganWater";

const maskWidth = 280;
const maskHeight = 138;
const pitch = 4;
const duration = 2.45;

interface Particle extends SloganPoint {
  angle: number;
  distance: number;
  lag: number;
  spin: number;
}

function makeParticles(): Particle[] {
  const mask = atob(maskData);
  let seed = 20261219;
  const random = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const particles: Particle[] = [];
  for (let row = 0; row < maskHeight; row++) {
    for (let column = 0; column < maskWidth; column++) {
      const index = row * maskWidth + column;
      if (!(mask.charCodeAt(index >> 3) & (1 << (index & 7)))) continue;
      const x = (column - 139.5) * pitch;
      const y = (row - 68.5) * pitch;
      const radius = Math.hypot(x, y);
      const angle = Math.atan2(y, x);
      const wing =
        Math.sin(7 * angle + radius * 0.013) + 0.55 * Math.cos(11 * angle - radius * 0.019);
      particles.push({
        x,
        y,
        angle: angle + 0.24 * wing + 0.27 * (random() - 0.5),
        distance: 76 + radius * 0.74 + random() * 125 + 22 * wing,
        lag: random() * 0.32 + 0.055 * (1 + wing * 0.6),
        spin: 0.34 * wing + 0.34 * (random() - 0.5),
        q: random(),
        phase: random() * Math.PI * 2,
      });
    }
  }
  return particles;
}

export class SloganParticles {
  private readonly context: CanvasRenderingContext2D;
  private readonly rest: HTMLCanvasElement;
  private pixels: ImageData;
  private words: Uint32Array;
  private readonly color: number;
  private scale = 1;
  private age = 0;
  private frozen = false;

  static async create(canvas: HTMLCanvasElement): Promise<SloganParticles> {
    const points = makeParticles();
    const water = await createSloganWater(points);
    return new SloganParticles(canvas, points, water);
  }

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly points: Particle[],
    readonly water: WaterSolver,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D unavailable");
    this.context = context;
    this.rest = document.createElement("canvas");
    this.color = new Uint32Array(new Uint8Array([255, 150, 68, 255]).buffer)[0]!;
    this.pixels = context.createImageData(1, 1);
    this.words = new Uint32Array(this.pixels.data.buffer);
  }

  get active(): boolean {
    return this.age < duration || this.water.life > 0;
  }

  resize(width: number, height: number, sloganWidth: number): void {
    const density = Math.min(
      1.35,
      window.devicePixelRatio || 1,
      Math.sqrt(960000 / Math.max(1, width * height)),
    );
    this.canvas.width = Math.max(1, Math.round(width * density));
    this.canvas.height = Math.max(1, Math.round(height * density));
    this.scale = (sloganWidth * density) / 1120;
    this.pixels = this.context.createImageData(this.canvas.width, this.canvas.height);
    this.words = new Uint32Array(this.pixels.data.buffer);
    this.rest.width = this.canvas.width;
    this.rest.height = this.canvas.height;
    const rest = this.rest.getContext("2d");
    if (rest) {
      rest.fillStyle = "rgb(255, 150, 68)";
      for (const { x, y } of this.points) {
        const half = (pitch + 0.56) * this.scale * 0.5;
        const px = this.canvas.width * 0.5 + x * this.scale;
        const py = this.canvas.height * 0.5 + y * this.scale;
        const left = Math.round(px - half),
          top = Math.round(py - half);
        rest.fillRect(
          left,
          top,
          Math.max(1, Math.round(px + half) - left),
          Math.max(1, Math.round(py + half) - top),
        );
      }
    }
    this.frozen = false;
    this.paint();
  }

  stroke(x: number, y: number, nextX: number, nextY: number, dt: number): void {
    this.water.stroke(x, y, nextX, nextY, dt);
  }

  finishIntro(): void {
    this.age = duration;
  }

  resetWater(): void {
    this.water.reset();
  }

  frame(seconds: number): void {
    this.age = Math.min(duration, this.age + seconds);
    if (this.water.life) {
      const count = Math.max(1, Math.min(3, Math.ceil(seconds * 120 - 1e-6)));
      for (let i = 0; i < count; i++) this.water.step(seconds / count);
    }
    this.paint();
  }

  paint(): void {
    const { width, height } = this.canvas;
    if (!this.active) {
      if (!this.frozen) {
        this.context.clearRect(0, 0, width, height);
        this.context.drawImage(this.rest, 0, 0);
        this.frozen = true;
      }
      return;
    }
    this.frozen = false;
    this.words.fill(0);
    const scale = this.scale;
    for (let i = 0; i < this.points.length; i++) {
      const particle = this.points[i]!;
      let x = this.water.x[i]!,
        y = this.water.y[i]!;
      let size = pitch;
      if (this.age < duration) {
        const elapsed = this.age - particle.lag;
        if (elapsed <= 0) continue;
        const out = 1 - Math.exp(-3.6 * elapsed);
        const angle = particle.angle + particle.spin * (1.5 - out) + 0.54 * (out - 1);
        const distance =
          particle.distance * out * (1 + 0.09 * Math.sin(3.6 * elapsed + particle.phase));
        const t = clamp((elapsed - 0.29 - particle.q * 0.21) / (0.96 + 0.26 * particle.q));
        const mix = smooth(t) + 0.14 * Math.sin(Math.PI * t) * smooth((t - 0.48) * 3);
        x += (distance * Math.cos(angle) - particle.x) * (1 - mix);
        y += (distance * Math.sin(angle) - particle.y) * (1 - mix);
        size *= 0.57 + 0.42 * particle.q + (0.43 - 0.42 * particle.q) * mix;
      }
      const travel =
        Math.abs(this.water.x[i]! - particle.x) + Math.abs(this.water.y[i]! - particle.y);
      if (travel > 1) size *= 1 - clamp(travel / 67) * (0.23 - 0.18 * particle.q);
      size += smooth((this.age - 1.12) / 0.74) * 0.56 * (1 - clamp(travel / 14));
      const px = width * 0.5 + scale * x;
      const py = height * 0.5 + scale * y;
      const half = scale * size * 0.5;
      const left = Math.round(px - half),
        top = Math.round(py - half);
      const fromX = Math.max(0, left),
        endX = Math.min(width, Math.max(left + 1, Math.round(px + half)));
      const fromY = Math.max(0, top),
        endY = Math.min(height, Math.max(top + 1, Math.round(py + half)));
      if (fromX >= endX || fromY >= endY) continue;
      for (let row = fromY; row < endY; row++)
        this.words.fill(this.color, row * width + fromX, row * width + endX);
    }
    this.context.putImageData(this.pixels, 0, 0);
  }
}
