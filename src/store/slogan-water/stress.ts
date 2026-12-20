export const stepSeconds = 1 / 120;
export const warmupSteps = 120;
export const measuredSteps = 600;

export function stressPoint(step: number): [number, number] {
  const time = step * stepSeconds;
  return [470 * Math.sin(55 * time), 215 * Math.sin(87 * time)];
}

export class WaterStressTest {
  steps = 0;
  elapsed = 0;
  private min = Infinity;
  private max = 0;
  private readonly timings: number[] = [];

  record(cells: number, ms: number): void {
    if (this.steps >= warmupSteps && cells >= 7000) {
      this.min = Math.min(this.min, cells);
      this.max = Math.max(this.max, cells);
      this.timings.push(ms);
    }
    this.steps++;
  }

  get finished(): boolean {
    return this.steps >= warmupSteps + measuredSteps;
  }

  get progress(): string {
    return this.steps < warmupSteps
      ? "预热中…"
      : `压测中 · ${this.steps - warmupSteps}/${measuredSteps} 步`;
  }

  summary(): string {
    const sorted = this.timings.sort((left, right) => left - right);
    const count = sorted.length;
    if (!count) return "未达到 7,000 个活跃单元";
    const mean = sorted.reduce((sum, ms) => sum + ms, 0) / count;
    const p95 = sorted[Math.ceil(count * 0.95) - 1]!;
    const max = sorted[count - 1]!;
    const slow = sorted.filter((ms) => ms > 3.00001).length;
    return `${this.min}–${this.max} 格 · ${count}/${measuredSteps} 步\n平均 ${mean.toFixed(2)} · P95 ${p95.toFixed(2)} · 最慢 ${max.toFixed(2)} ms\n超过 3 ms · ${slow} 步`;
  }
}
