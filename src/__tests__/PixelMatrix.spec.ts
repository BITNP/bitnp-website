import { afterEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";

import PixelMatrix from "@/components/PixelMatrix.vue";
import {
  SLOGAN_INITIAL_PATTERN,
  SLOGAN_MATRIX_COLUMNS,
  SLOGAN_MATRIX_ROWS,
} from "@/pages/index/sloganPattern";
import {
  applyOperationsToPattern,
  createRandomDisturbanceOperations,
  scheduleOperationsFromCenter,
  solvePixelMatrix,
  solvePixelMatrixWithLeftEdgePerturbations,
  usePixelMatrixStore,
} from "@/store/pixelMatrix";
import type { PixelMatrixOperation } from "@/store/pixelMatrix";

const zeroPattern: readonly string[] = ["000", "000", "000"];
const singlePixelPattern: readonly string[] = ["010", "111", "010"];

const createRect = (width: number, height: number): DOMRect => ({
  bottom: height,
  height,
  left: 0,
  right: width,
  top: 0,
  width,
  x: 0,
  y: 0,
  toJSON: () => ({}),
});

const dispatchPointerEvent = async (
  element: Element,
  type: "pointercancel" | "pointerdown" | "pointerleave" | "pointermove" | "pointerup",
  clientX = 0,
  clientY = 0,
  pointerType: "mouse" | "touch" = "mouse",
  pointerId = 1,
): Promise<void> => {
  const event = new MouseEvent(type, {
    bubbles: type !== "pointerleave",
    cancelable: type !== "pointerleave",
    clientX,
    clientY,
  });

  Object.defineProperty(event, "pointerType", {
    configurable: true,
    value: pointerType,
  });
  Object.defineProperty(event, "pointerId", {
    configurable: true,
    value: pointerId,
  });

  element.dispatchEvent(event);
  await nextTick();
};

enableAutoUnmount(afterEach);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("pixel matrix store", () => {
  it("toggles the center pixel and its orthogonal neighbors", () => {
    setActivePinia(createPinia());
    const store = usePixelMatrixStore();

    store.initialize(zeroPattern, 3);
    const result = store.toggleCross(4);

    expect(result).toMatchObject({ column: 2, row: 2, toggledCount: 5 });
    expect(result?.changes).toHaveLength(5);
    expect(store.currentRows).toEqual(["010", "111", "010"]);
    expect(store.isInitial).toBe(false);
  });

  it("skips out-of-bounds neighbors and can restore the initial pattern", () => {
    setActivePinia(createPinia());
    const store = usePixelMatrixStore();

    store.initialize(zeroPattern, 3);
    const result = store.toggleCross(0);

    expect(result).toMatchObject({ column: 1, row: 1, toggledCount: 3 });
    expect(store.currentRows).toEqual(["110", "100", "000"]);

    store.toggleCross(0);
    expect(store.currentRows).toEqual(zeroPattern);
    expect(store.isInitial).toBe(true);
  });

  it("can initialize from zero and apply a solved batch atomically", () => {
    setActivePinia(createPinia());
    const store = usePixelMatrixStore();
    const solveResult = solvePixelMatrix(zeroPattern, singlePixelPattern, 3);

    store.initialize(singlePixelPattern, 3, { startFromZero: true });

    expect(store.currentRows).toEqual(zeroPattern);
    expect(store.initialRows).toEqual(singlePixelPattern);

    const applyResult = store.applyOperations(solveResult.operations);

    expect(applyResult.changes.length).toBeGreaterThan(0);
    expect(store.currentRows).toEqual(singlePixelPattern);
    expect(store.isInitial).toBe(true);
  });
});

describe("pixel matrix solver", () => {
  it("keeps the center and randomly selects 10-15 surrounding positions", () => {
    const centerIndex = 4 * 9 + 4;
    const minimumOperations = createRandomDisturbanceOperations(
      centerIndex,
      9,
      9,
      2,
      "cross",
      () => 0,
    );
    const maximumOperations = createRandomDisturbanceOperations(
      centerIndex,
      9,
      9,
      2,
      "cross",
      () => 0.999999,
    );
    const cornerOperations = createRandomDisturbanceOperations(0, 9, 9, 2, "cross", () => 0);
    const singleOperations = createRandomDisturbanceOperations(
      centerIndex,
      9,
      9,
      2,
      "single",
      () => 0,
    );

    expect(minimumOperations).toHaveLength(11);
    expect(maximumOperations).toHaveLength(16);
    expect(minimumOperations[0]).toEqual({ column: 4, row: 4, type: "cross" });
    expect(maximumOperations[0]).toEqual({ column: 4, row: 4, type: "cross" });
    expect(
      new Set(minimumOperations.map((operation) => operation.row * 9 + operation.column)).size,
    ).toBe(11);
    expect(
      new Set(maximumOperations.map((operation) => operation.row * 9 + operation.column)).size,
    ).toBe(16);
    expect(cornerOperations).toHaveLength(9);
    expect(singleOperations).toHaveLength(11);
    expect(singleOperations.every((operation) => operation.type === "single")).toBe(true);
    expect(singleOperations[0]).toEqual({ column: 4, row: 4, type: "single" });
  });

  it("schedules diffusion operations around a custom center", () => {
    const operations: readonly PixelMatrixOperation[] = [
      { column: 0, row: 0, type: "cross" },
      { column: 8, row: 8, type: "cross" },
      { column: 7, row: 8, type: "cross" },
    ];
    const scheduledOperations = scheduleOperationsFromCenter(operations, 9, 9, 1000, {
      column: 8,
      row: 8,
    });

    expect(scheduledOperations[0]).toMatchObject({ column: 8, row: 8, timeMs: 0 });
    expect(scheduledOperations[1]).toMatchObject({ column: 7, row: 8 });
    expect(scheduledOperations[1]?.timeMs).toBeGreaterThan(0);
    expect(scheduledOperations[2]).toMatchObject({ column: 0, row: 0, timeMs: 1000 });
  });

  it("adds recorded random left-edge disturbances to the opening solution", () => {
    const sourcePattern: readonly string[] = Array.from({ length: 9 }, () => "000000000");
    const targetPattern: readonly string[] = [
      "000000000",
      "000000000",
      "000000000",
      "000000000",
      "000001000",
      "000000000",
      "000000000",
      "000000000",
      "000000000",
    ];
    const solveResult = solvePixelMatrixWithLeftEdgePerturbations(
      sourcePattern,
      targetPattern,
      9,
      3,
      () => 0,
    );

    expect(solveResult.edgeDisturbanceOperations).toHaveLength(3);
    expect(
      solveResult.edgeDisturbanceOperations.every(
        (operation) => operation.column === 0 && operation.type === "cross",
      ),
    ).toBe(true);
    expect(
      new Set(solveResult.edgeDisturbanceOperations.map((operation) => operation.row)).size,
    ).toBe(3);
    expect(solveResult.operations.slice(0, 3)).toEqual(solveResult.edgeDisturbanceOperations);
    expect(applyOperationsToPattern(sourcePattern, 9, solveResult.operations)).toEqual(
      targetPattern,
    );
  });

  it("removes the six marked spikes from the lower slogan", () => {
    const removedSpikeCoordinates: readonly (readonly [number, number])[] = [
      [57, 134],
      [57, 108],
      [57, 95],
      [61, 138],
      [80, 59],
      [95, 88],
    ];

    for (const [row, column] of removedSpikeCoordinates) {
      expect(SLOGAN_INITIAL_PATTERN[row]?.[column]).toBe("0");
    }

    const litCount = SLOGAN_INITIAL_PATTERN.reduce((count, row) => {
      return count + Array.from(row).filter((state) => state === "1").length;
    }, 0);

    expect(litCount).toBe(6826);
  });

  it("converts an arbitrary source pattern into the target pattern", () => {
    const sourcePattern: readonly string[] = ["101", "010", "001"];
    const targetPattern: readonly string[] = ["010", "111", "100"];
    const solveResult = solvePixelMatrix(sourcePattern, targetPattern, 3);
    const crossOperations = solveResult.operations.filter(
      (operation) => operation.type === "cross",
    );
    const singleOperations = solveResult.operations.filter(
      (operation) => operation.type === "single",
    );

    expect(applyOperationsToPattern(sourcePattern, 3, solveResult.operations)).toEqual(
      targetPattern,
    );
    expect(crossOperations.every((operation) => operation.column > 0)).toBe(true);
    expect(singleOperations.every((operation) => operation.column === 2)).toBe(true);
  });

  it("solves the homepage slogan and preserves the target when ordered from center", () => {
    expect(SLOGAN_MATRIX_COLUMNS).toBe(240);
    expect(SLOGAN_MATRIX_ROWS).toBe(102);
    expect(SLOGAN_INITIAL_PATTERN).toHaveLength(SLOGAN_MATRIX_ROWS);
    expect(SLOGAN_INITIAL_PATTERN.every((row) => row.length === SLOGAN_MATRIX_COLUMNS)).toBe(true);
    expect(SLOGAN_INITIAL_PATTERN[0]).toBe("0".repeat(SLOGAN_MATRIX_COLUMNS));

    const zeroSlogan = SLOGAN_INITIAL_PATTERN.map(() => "0".repeat(SLOGAN_MATRIX_COLUMNS));
    const solveResult = solvePixelMatrix(zeroSlogan, SLOGAN_INITIAL_PATTERN, SLOGAN_MATRIX_COLUMNS);
    const scheduledOperations = scheduleOperationsFromCenter(
      solveResult.operations,
      SLOGAN_INITIAL_PATTERN.length,
      SLOGAN_MATRIX_COLUMNS,
      2400,
    );

    expect(solveResult.cheatCount).toBeGreaterThan(0);
    expect(
      solveResult.operations
        .filter((operation) => operation.type === "single")
        .every((operation) => operation.column === SLOGAN_MATRIX_COLUMNS - 1),
    ).toBe(true);
    expect(
      applyOperationsToPattern(zeroSlogan, SLOGAN_MATRIX_COLUMNS, solveResult.operations),
    ).toEqual(SLOGAN_INITIAL_PATTERN);
    expect(
      applyOperationsToPattern(zeroSlogan, SLOGAN_MATRIX_COLUMNS, scheduledOperations),
    ).toEqual(SLOGAN_INITIAL_PATTERN);

    for (let index = 1; index < scheduledOperations.length; index += 1) {
      const previousTime = scheduledOperations[index - 1]?.timeMs ?? 0;
      const currentTime = scheduledOperations[index]?.timeMs ?? 0;
      expect(currentTime).toBeGreaterThanOrEqual(previousTime);
    }
  });
});

describe("PixelMatrix", () => {
  it("clears a 4x4 transparent area when the mouse enters a new cell", async () => {
    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        ariaLabel: "测试矩阵",
        columns: 3,
        disturbanceMode: "cross",
        initialPattern: singlePixelPattern,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(300, 300));

    expect(wrapper.find("canvas").exists()).toBe(true);
    expect(wrapper.find(".pixel-matrix__cell").exists()).toBe(false);

    await grid.trigger("click", { clientX: 50, clientY: 50 });
    expect(store.currentRows).toEqual(singlePixelPattern);

    await dispatchPointerEvent(grid.element, "pointermove", 50, 50);

    expect(store.currentRows).toEqual(zeroPattern);
    expect(wrapper.get(".pixel-matrix__status").text()).toContain("第 1 行、第 1 列");
    expect(wrapper.find(".pixel-matrix__hint").exists()).toBe(false);
    expect(wrapper.find(".pixel-matrix__reset").exists()).toBe(false);

    await dispatchPointerEvent(grid.element, "pointermove", 60, 60);
    expect(store.currentRows).toEqual(zeroPattern);

    await dispatchPointerEvent(grid.element, "pointermove", 150, 150);
    expect(store.currentRows).toEqual(zeroPattern);
  });

  it("defaults to single-cell disturbance mode", async () => {
    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 3,
        initialPattern: zeroPattern,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(300, 300));

    await dispatchPointerEvent(grid.element, "pointermove", 50, 50);

    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("1");
  });

  it("recovers each disturbance 500ms after it occurs", async () => {
    vi.useFakeTimers();

    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 3,
        disturbanceMode: "cross",
        initialPattern: singlePixelPattern,
        recoveryDelayMs: 500,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");
    const exposed = wrapper.vm as unknown as {
      getActiveDisturbances: () => readonly { column: number; row: number }[];
    };

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(300, 300));

    await dispatchPointerEvent(grid.element, "pointermove", 50, 50);

    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("1");
    expect(exposed.getActiveDisturbances()).toEqual([
      expect.objectContaining({ column: 0, row: 0 }),
    ]);

    vi.advanceTimersByTime(499);
    await nextTick();
    expect(grid.attributes("data-disturbance-count")).toBe("1");

    vi.advanceTimersByTime(1);
    await nextTick();
    expect(grid.attributes("data-disturbance-count")).toBe("0");
    expect(grid.attributes("data-solution-playing")).toBe("false");

    // 足够多轮自愈扩散后，被擦除的原图案会被完整重新填充。
    vi.advanceTimersByTime(3000);
    await nextTick();
    expect(store.currentRows).toEqual(singlePixelPattern);
  });

  it("spreads disturbed pixels organically during the recovery window and restores exact state", async () => {
    vi.useFakeTimers();

    const largerZeroPattern: readonly string[] = Array.from({ length: 7 }, () => "0000000");
    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 7,
        disturbanceMode: "single",
        initialPattern: largerZeroPattern,
        recoveryDelayMs: 500,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(700, 700));
    vi.spyOn(Math, "random").mockReturnValue(0.1);

    await dispatchPointerEvent(grid.element, "pointermove", 350, 350);
    const afterInitialDisturbance = store.currentRows.slice();
    expect(afterInitialDisturbance).toEqual(largerZeroPattern);

    // 等待一个扩散间隔（100ms）后，波前应向外扩散并修改真实矩阵状态。
    vi.advanceTimersByTime(100);
    await nextTick();
    expect(store.currentRows).not.toEqual(afterInitialDisturbance);
    expect(grid.attributes("data-disturbance-count")).toBe("1");

    // 500ms 到期后，累计施加的扩散与回退操作被反向抵消，精确恢复初始图案。
    vi.advanceTimersByTime(400);
    await nextTick();
    expect(store.currentRows).toEqual(largerZeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("0");
  });

  it("recovers multiple disturbances independently without resetting earlier timers", async () => {
    vi.useFakeTimers();

    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 3,
        disturbanceMode: "cross",
        initialPattern: singlePixelPattern,
        recoveryDelayMs: 500,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(300, 300));

    await dispatchPointerEvent(grid.element, "pointermove", 50, 50);
    vi.advanceTimersByTime(300);

    await dispatchPointerEvent(grid.element, "pointermove", 150, 150);
    expect(grid.attributes("data-disturbance-count")).toBe("2");

    vi.advanceTimersByTime(200);
    await nextTick();
    expect(grid.attributes("data-disturbance-count")).toBe("1");

    vi.advanceTimersByTime(299);
    await nextTick();
    expect(grid.attributes("data-disturbance-count")).toBe("1");

    vi.advanceTimersByTime(1);
    await nextTick();
    expect(grid.attributes("data-disturbance-count")).toBe("0");

    vi.advanceTimersByTime(1000);
    await nextTick();
    expect(store.currentRows).toEqual(singlePixelPattern);
  });

  it("regrows erased pixels organically from remaining pattern until filled", async () => {
    vi.useFakeTimers();

    const solidBlockPattern: readonly string[] = Array.from({ length: 11 }, () => "1".repeat(11));
    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 11,
        disturbanceMode: "single",
        initialPattern: solidBlockPattern,
        recoveryDelayMs: 500,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(1100, 1100));
    vi.spyOn(Math, "random").mockReturnValue(0.3);

    await dispatchPointerEvent(grid.element, "pointermove", 550, 550);
    const initialErasedLitCount = Number(grid.attributes("data-lit-count"));
    expect(initialErasedLitCount).toBeLessThan(121);
    expect(initialErasedLitCount).toBeGreaterThan(0);

    // 经过一轮自愈扩散（100ms），被擦除缺口的边界像素开始被回填。
    vi.advanceTimersByTime(100);
    await nextTick();
    const afterOneStepLitCount = Number(grid.attributes("data-lit-count"));
    expect(afterOneStepLitCount).toBeGreaterThan(initialErasedLitCount);

    // 再经过足够轮次后，所有被擦除部分全部重新填满。
    vi.advanceTimersByTime(3000);
    await nextTick();
    expect(store.currentRows).toEqual(solidBlockPattern);
    expect(grid.attributes("data-lit-count")).toBe("121");
  });

  it("triggers touch disturbances from pointermove instead of animation ticks", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);

    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 3,
        disturbanceMode: "cross",
        initialPattern: zeroPattern,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    vi.spyOn(grid.element, "getBoundingClientRect").mockReturnValue(createRect(300, 300));

    await dispatchPointerEvent(grid.element, "pointerdown", 50, 50, "touch", 1);
    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("0");

    await dispatchPointerEvent(grid.element, "pointermove", 50, 50, "touch", 1);
    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("1");

    await dispatchPointerEvent(grid.element, "pointermove", 60, 60, "touch", 1);
    expect(grid.attributes("data-disturbance-count")).toBe("1");

    await dispatchPointerEvent(grid.element, "pointermove", 150, 150, "touch", 1);
    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("2");

    await dispatchPointerEvent(grid.element, "pointerup", 150, 150, "touch", 1);
    expect(grid.attributes("data-disturbance-count")).toBe("2");

    await dispatchPointerEvent(grid.element, "pointerdown", 50, 50, "touch", 2);
    await dispatchPointerEvent(grid.element, "pointerup", 50, 50, "touch", 2);
    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-disturbance-count")).toBe("3");
  });

  it("supports keyboard navigation and programmatic reset", async () => {
    const pinia = createPinia();
    const wrapper = mount(PixelMatrix, {
      props: {
        columns: 3,
        disturbanceMode: "cross",
        initialPattern: singlePixelPattern,
      },
      global: {
        plugins: [pinia],
      },
    });
    const store = usePixelMatrixStore(pinia);
    const grid = wrapper.get(".pixel-matrix__grid");

    await grid.trigger("keydown", { key: "ArrowRight" });
    await grid.trigger("keydown", { key: "Enter" });

    expect(store.currentRows).toEqual(zeroPattern);
    expect(grid.attributes("data-lit-count")).toBe("0");

    const exposed = wrapper.vm as unknown as { reset: () => void };
    exposed.reset();
    await nextTick();

    expect(store.currentRows).toEqual(singlePixelPattern);
    expect(grid.attributes("data-lit-count")).toBe("5");
  });
});
