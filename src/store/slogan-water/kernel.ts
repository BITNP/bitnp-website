export interface WaterKernel {
  memory: {
    readonly buffer: ArrayBuffer;
    grow(pages: number): number;
  };
  mesh(): number;
  touches(): number;
  pointData(): number;
  coordX(): number;
  coordY(): number;
  buffer(): number;
  reset(): void;
  clearPoints(count: number): void;
  field(
    time: number,
    dt: number,
    adapt: number,
    strokes: number,
    count: number,
    prepare: number,
  ): number;
  movePoints(dt: number, count: number): number;
}
