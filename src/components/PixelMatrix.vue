<template>
  <div class="pixel-matrix" :class="{ 'pixel-matrix--fullscreen': props.fullScreen }">
    <div
      ref="gridEl"
      class="pixel-matrix__grid"
      :style="gridStyle"
      role="application"
      tabindex="0"
      :data-columns="pixelMatrix.columns"
      :data-disturbance-count="disturbanceCount"
      :data-rows="pixelMatrix.rowsCount"
      :data-lit-count="pixelMatrix.litCount"
      :data-solve-operations="solveOperationCount"
      :data-solution-count="solutionPlaybackCount"
      :data-solution-playing="isSolutionPlaying"
      @pointermove="handleGridPointerMove"
      @pointerleave="handleGridPointerLeave"
      @keydown="handleGridKeydown"
      @pointerdown="handleGridPointerDown"
      @pointerup="handleGridPointerUp"
      @pointercancel="handleGridPointerCancel"
      @focus="handleGridFocus"
      @blur="handleGridBlur"
    >
      <canvas ref="canvasEl" class="pixel-matrix__canvas" aria-hidden="true" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { CSSProperties } from "vue";
import { applyScheduleEasing, usePixelMatrixStore } from "@/store/pixelMatrix";
import type {
  PixelChange,
  PixelMatrixOperation,
  PixelMatrixScheduledOperation,
} from "@/store/pixelMatrix";

interface PixelMatrixProps {
  ariaLabel?: string;
  autoSolve?: boolean;
  columns: number;
  fullScreen?: boolean;
  initialPattern: readonly string[];
  recoveryDelayMs?: number;
  solveDurationMs?: number;
  solveEasingExponent?: number;
}

interface FullScreenGridMetrics {
  columns: number;
  offsetColumn: number;
  offsetRow: number;
  rows: number;
}

interface PixelMatrixExposed {
  getActiveDisturbances: () => readonly PixelMatrixDisturbanceSnapshot[];
  reset: () => void;
}

interface PixelMatrixDisturbanceSnapshot {
  column: number;
  row: number;
}

interface DisturbanceRecoveryRecord extends PixelMatrixDisturbanceSnapshot {
  activeRingCells: PixelMatrixDisturbanceSnapshot[];
  mutationIntervalId: number | null;
  operations: PixelMatrixOperation[];
  ripplePhase: number;
  rippleRadius: number;
  timeoutId: number;
}

interface MatrixGridStyle extends CSSProperties {
  "--matrix-aspect": string;
}

interface CanvasLayout {
  columnEdges: readonly number[];
  cursorLineWidth: number;
  height: number;
  rowEdges: readonly number[];
  width: number;
}

interface MatrixPalette {
  cellOn: string;
  cursor: string;
}

interface CellRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

interface SolutionPlayback {
  nextIndex: number;
  operationCount: number;
  operations: readonly PixelMatrixScheduledOperation[];
  startedAt: number;
}

const DEFAULT_RECOVERY_DELAY_MS = 200;
// 鼠标圆形擦除范围半径（单位：像素格）。
const CLEAR_AREA_RADIUS = 3;
// 自愈扩散步进间隔（ms），数值越小恢复越快。
const REGROW_INTERVAL_MS = 80;
// 自愈扩散概率：正交邻接、斜向邻接、孤岛随机萌发。
const REGROW_ORTHOGONAL_CHANCE = 0.25;
const REGROW_DIAGONAL_CHANCE = 0.14;
const REGROW_ISLAND_SEED_CHANCE = 0.2;
const REGROW_NEIGHBORS: readonly (readonly [number, number, boolean])[] = [
  [-1, 0, true],
  [1, 0, true],
  [0, -1, true],
  [0, 1, true],
  [-1, -1, false],
  [-1, 1, false],
  [1, -1, false],
  [1, 1, false],
];
const DISTURBANCE_MUTATION_INTERVAL_MS = 100;
const DISTURBANCE_MAX_SPREAD_RADIUS = 8;
const RIPPLE_TRIGGER_CHANCE = 0.4;
const RIPPLE_INITIAL_RADIUS = 1;
const RIPPLE_RADIUS_STEP = 1.45;
const RIPPLE_HALF_BAND = 0.78;
const RIPPLE_WOBBLE_AMPLITUDE = 0.48;
const RIPPLE_SPAWN_MIN_CHANCE = 0.22;
const RIPPLE_SPAWN_DECAY = 0.85;
const RIPPLE_FADE_BASE_CHANCE = 0.78;
const RIPPLE_FADE_GROWTH = 0.2;
const FULL_SCREEN_MAX_CONTENT_WIDTH_CSS = 1120;
const FULL_SCREEN_HORIZONTAL_PADDING_DESKTOP_CSS = 32;
const FULL_SCREEN_HORIZONTAL_PADDING_MOBILE_CSS = 0;
const FULL_SCREEN_MOBILE_BREAKPOINT_CSS = 640;
const SOLUTION_START_DELAY_MS = 320;
// 开屏扩散波前边缘厚度（单位：像素格）：起始较粗，随扩散进度收窄并变稀疏。
const SOLUTION_WAVE_MAX_THICKNESS_CELLS = 12;
const SOLUTION_WAVE_MIN_THICKNESS_CELLS = 2;
const SOLUTION_WAVE_MAX_DENSITY = 0.75;
const SOLUTION_WAVE_MIN_DENSITY = 0.1;
const MAX_DEVICE_PIXEL_RATIO = 4;

const DEFAULT_PALETTE: MatrixPalette = {
  cellOn: "rgb(235, 132, 48)",
  cursor: "rgb(86, 47, 0)",
};

const props = withDefaults(defineProps<PixelMatrixProps>(), {
  autoSolve: false,
  fullScreen: false,
  recoveryDelayMs: DEFAULT_RECOVERY_DELAY_MS,
  solveDurationMs: 2400,
  solveEasingExponent: 2.2,
});

const pixelMatrix = usePixelMatrixStore();
const gridEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const activeIndex = ref<number>(0);
const hasFocus = ref<boolean>(false);
const showFocusCursor = ref<boolean>(false);
const isSolutionPlaying = ref<boolean>(false);
const solutionPlaybackCount = ref<number>(0);
const solveOperationCount = ref<number>(0);
const disturbanceCount = ref<number>(0);

const disturbanceRecords = new Set<DisturbanceRecoveryRecord>();
const erasedCells = new Set<number>();
let regrowIntervalId: number | null = null;

let palette: MatrixPalette = resolvePalette();
let canvasContext: CanvasRenderingContext2D | null = null;
let staticCanvas: HTMLCanvasElement | null = null;
let staticContext: CanvasRenderingContext2D | null = null;
let layout: CanvasLayout | null = null;
let animationFrameId: number | null = null;
let lastHoveredCellIndex: number | null = null;
let activeTouchPointerId: number | null = null;
let touchHasTriggeredDisturbance = false;
let plannedSolutionOperations: readonly PixelMatrixScheduledOperation[] = [];
const solutionPlaybacks = new Set<SolutionPlayback>();
let pendingSolutionStart = false;
let resizeObserver: ResizeObserver | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let prefersReducedMotion = false;
let fullScreenGrid: FullScreenGridMetrics | null = null;
let hasInitializedMatrix = false;

function resolvePalette(): MatrixPalette {
  if (typeof window === "undefined") {
    return DEFAULT_PALETTE;
  }

  const rootStyle = getComputedStyle(document.documentElement);
  const readProperty = (property: string, fallback: string): string => {
    const value = rootStyle.getPropertyValue(property).trim();
    return value || fallback;
  };

  return {
    cellOn: readProperty("--matrix-cell-on", DEFAULT_PALETTE.cellOn),
    cursor: readProperty("--text-strong", DEFAULT_PALETTE.cursor),
  };
}

const clamp = (value: number, minimum: number, maximum: number): number => {
  return Math.min(maximum, Math.max(minimum, value));
};

const buildEdges = (size: number, count: number): number[] => {
  const edges: number[] = [];

  for (let index = 0; index <= count; index += 1) {
    edges.push(Math.round((size * index) / count));
  }

  return edges;
};

const getCellRect = (index: number, currentLayout: CanvasLayout): CellRect | null => {
  const columns = pixelMatrix.columns;

  if (columns <= 0 || !Number.isInteger(index) || index < 0) {
    return null;
  }

  const row = Math.floor(index / columns);
  const column = index % columns;
  const x0 = currentLayout.columnEdges[column];
  const x1 = currentLayout.columnEdges[column + 1];
  const y0 = currentLayout.rowEdges[row];
  const y1 = currentLayout.rowEdges[row + 1];

  if (x0 === undefined || x1 === undefined || y0 === undefined || y1 === undefined) {
    return null;
  }

  return {
    height: y1 - y0,
    width: x1 - x0,
    x: x0,
    y: y0,
  };
};

const findInitialCursorIndex = (pattern: readonly string[], columns: number): number => {
  for (let rowIndex = 0; rowIndex < pattern.length; rowIndex += 1) {
    const columnIndex = (pattern[rowIndex] ?? "").indexOf("1");

    if (columnIndex >= 0) {
      return rowIndex * columns + columnIndex;
    }
  }

  return 0;
};

const gridStyle = computed<MatrixGridStyle>(() => {
  const columns = Math.max(1, pixelMatrix.columns);
  const rows = Math.max(1, pixelMatrix.rowsCount);

  return {
    "--matrix-aspect": `${columns} / ${rows}`,
  };
});

const drawFocusCursor = (currentLayout: CanvasLayout): void => {
  if (!canvasContext || !hasFocus.value || !showFocusCursor.value) {
    return;
  }

  const cellRect = getCellRect(activeIndex.value, currentLayout);

  if (!cellRect) {
    return;
  }

  const inset = Math.min(
    currentLayout.cursorLineWidth + 1,
    cellRect.width / 4,
    cellRect.height / 4,
  );

  canvasContext.save();
  canvasContext.lineWidth = currentLayout.cursorLineWidth;
  canvasContext.strokeStyle = palette.cursor;
  canvasContext.strokeRect(
    cellRect.x + inset,
    cellRect.y + inset,
    Math.max(1, cellRect.width - inset * 2),
    Math.max(1, cellRect.height - inset * 2),
  );
  canvasContext.restore();
};

const rebuildStaticLayer = (): void => {
  if (!layout || !staticCanvas || !staticContext || !canvasEl.value) {
    return;
  }

  const backingWidth = canvasEl.value.width;
  const backingHeight = canvasEl.value.height;

  if (staticCanvas.width !== backingWidth || staticCanvas.height !== backingHeight) {
    staticCanvas.width = backingWidth;
    staticCanvas.height = backingHeight;
  }

  staticContext.setTransform(1, 0, 0, 1, 0, 0);
  staticContext.clearRect(0, 0, backingWidth, backingHeight);

  staticContext.fillStyle = palette.cellOn;

  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.currentRows;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? "";
    const y0 = layout.rowEdges[rowIndex];
    const y1 = layout.rowEdges[rowIndex + 1];

    if (y0 === undefined || y1 === undefined) {
      continue;
    }

    for (let columnIndex = 0; columnIndex < columns; columnIndex += 1) {
      if (row.charAt(columnIndex) !== "1") {
        continue;
      }

      const x0 = layout.columnEdges[columnIndex];
      const x1 = layout.columnEdges[columnIndex + 1];

      if (x0 === undefined || x1 === undefined) {
        continue;
      }

      const cellWidth = x1 - x0;
      const cellHeight = y1 - y0;

      if (cellWidth > 0 && cellHeight > 0) {
        staticContext.fillRect(x0, y0, cellWidth, cellHeight);
      }
    }
  }
};

const updateStaticLayer = (changes: readonly PixelChange[]): void => {
  if (!layout || !staticContext) {
    return;
  }

  staticContext.save();

  for (const change of changes) {
    const cellRect = getCellRect(change.index, layout);

    if (!cellRect) {
      continue;
    }

    staticContext.clearRect(cellRect.x, cellRect.y, cellRect.width, cellRect.height);

    if (change.state === "1") {
      if (cellRect.width <= 0 || cellRect.height <= 0) {
        continue;
      }

      staticContext.fillStyle = palette.cellOn;
      staticContext.fillRect(cellRect.x, cellRect.y, cellRect.width, cellRect.height);
    }
  }

  staticContext.restore();
};

const applySolutionOperations = (operations: readonly PixelMatrixOperation[]): void => {
  const result = pixelMatrix.applyOperations(operations);

  updateStaticLayer(result.changes);
};

const finishSolutionPlayback = (playback: SolutionPlayback): void => {
  solutionPlaybacks.delete(playback);
  solutionPlaybackCount.value = solutionPlaybacks.size;

  if (solutionPlaybacks.size === 0 && !pendingSolutionStart) {
    isSolutionPlaying.value = false;
  }
};

const completePlaybackImmediately = (playback: SolutionPlayback): void => {
  const remainingOperations = playback.operations.slice(playback.nextIndex);

  if (remainingOperations.length > 0) {
    applySolutionOperations(remainingOperations);
  }

  finishSolutionPlayback(playback);
};

const completeSolutionImmediately = (): void => {
  for (const playback of Array.from(solutionPlaybacks)) {
    completePlaybackImmediately(playback);
  }

  requestDraw();

  if (pendingSolutionStart) {
    startInitialSolutionPlayback();
  }
};

const beginSolutionPlayback = (
  operations: readonly PixelMatrixScheduledOperation[],
  options: {
    operationCount: number;
    startDelayMs: number;
  },
): void => {
  if (operations.length === 0) {
    return;
  }

  const playback: SolutionPlayback = {
    nextIndex: 0,
    operationCount: options.operationCount,
    operations,
    startedAt: performance.now() + options.startDelayMs,
  };

  solutionPlaybacks.add(playback);
  solutionPlaybackCount.value = solutionPlaybacks.size;
  solveOperationCount.value = options.operationCount;
  isSolutionPlaying.value = true;

  if (prefersReducedMotion) {
    completePlaybackImmediately(playback);
    return;
  }

  scheduleNextAnimationFrame();
};

const startInitialSolutionPlayback = (): void => {
  pendingSolutionStart = false;

  if (!props.autoSolve || plannedSolutionOperations.length === 0) {
    isSolutionPlaying.value = solutionPlaybacks.size > 0;
    return;
  }

  beginSolutionPlayback(plannedSolutionOperations, {
    operationCount: solveOperationCount.value,
    startDelayMs: SOLUTION_START_DELAY_MS,
  });
};

const advanceSolutionPlaybacks = (timestamp: number): void => {
  for (const playback of Array.from(solutionPlaybacks)) {
    const elapsed = timestamp - playback.startedAt;
    const batch: PixelMatrixOperation[] = [];

    while (playback.nextIndex < playback.operations.length) {
      const operation = playback.operations[playback.nextIndex];

      if (!operation || operation.timeMs > elapsed) {
        break;
      }

      batch.push(operation);
      playback.nextIndex += 1;
    }

    if (batch.length > 0) {
      applySolutionOperations(batch);
    }

    if (playback.nextIndex >= playback.operations.length) {
      finishSolutionPlayback(playback);
    }
  }
};

const computeCellHash = (row: number, column: number): number => {
  let value = (row * 374761393 + column * 668265263) | 0;
  value = ((value ^ (value >>> 13)) * 1274126177) | 0;
  return ((value ^ (value >>> 16)) >>> 0) / 0xffffffff;
};

const buildWavefrontPlaybackOperations = (
  targetPattern: readonly string[],
  columns: number,
  durationMs: number,
  easingExponent: number,
): readonly PixelMatrixScheduledOperation[] => {
  const rows = targetPattern.length;

  if (rows <= 0 || columns <= 0) {
    return [];
  }

  const safeDuration = Math.max(0, durationMs);
  const centerRow = (rows - 1) / 2;
  const centerColumn = (columns - 1) / 2;
  const maxRadius = Math.hypot(centerRow, centerColumn) || 1;
  const scheduled: PixelMatrixScheduledOperation[] = [];

  // 用单一真实操作序列驱动圆形波前：
  // 标语像素到达时点亮并保持；背景像素按随进度衰减的密度和厚度成对点亮与熄灭。
  for (let row = 0; row < rows; row += 1) {
    const rowValue = targetPattern[row] ?? "";
    const deltaRow = row - centerRow;

    for (let column = 0; column < columns; column += 1) {
      const distance = Math.hypot(deltaRow, column - centerColumn);
      const enterTimeMs =
        safeDuration === 0
          ? 0
          : applyScheduleEasing(distance / maxRadius, easingExponent) * safeDuration;
      const isTargetLit = rowValue.charAt(column) === "1";

      if (isTargetLit) {
        scheduled.push({
          column,
          row,
          timeMs: enterTimeMs,
          type: "single",
        });
        continue;
      }

      const timeProgress = safeDuration > 0 ? clamp(enterTimeMs / safeDuration, 0, 1) : 1;
      const waveDensity = clamp(
        SOLUTION_WAVE_MAX_DENSITY -
          (SOLUTION_WAVE_MAX_DENSITY - SOLUTION_WAVE_MIN_DENSITY) * timeProgress,
        0,
        1,
      );

      if (computeCellHash(row, column) >= waveDensity) {
        continue;
      }

      const waveThickness =
        SOLUTION_WAVE_MAX_THICKNESS_CELLS +
        (SOLUTION_WAVE_MIN_THICKNESS_CELLS - SOLUTION_WAVE_MAX_THICKNESS_CELLS) * timeProgress;
      const exitDistance = Math.min(maxRadius, distance + waveThickness);
      const exitTimeMs =
        safeDuration === 0
          ? 0
          : applyScheduleEasing(exitDistance / maxRadius, easingExponent) * safeDuration;

      if (exitTimeMs <= enterTimeMs) {
        continue;
      }

      scheduled.push({
        column,
        row,
        timeMs: enterTimeMs,
        type: "single",
      });
      scheduled.push({
        column,
        row,
        timeMs: exitTimeMs,
        type: "single",
      });
    }
  }

  scheduled.sort((left, right) => {
    return left.timeMs - right.timeMs || left.row - right.row || left.column - right.column;
  });

  return scheduled;
};

const drawScene = (): void => {
  if (!canvasEl.value || !canvasContext || !layout || !staticCanvas) {
    return;
  }

  canvasContext.setTransform(1, 0, 0, 1, 0, 0);
  canvasContext.clearRect(0, 0, canvasEl.value.width, canvasEl.value.height);
  canvasContext.drawImage(staticCanvas, 0, 0);

  drawFocusCursor(layout);
};

const renderFrame = (timestamp: number): void => {
  animationFrameId = null;

  if (solutionPlaybacks.size > 0) {
    advanceSolutionPlaybacks(timestamp);
  }

  drawScene();

  // 扩散播放期间直接跟随浏览器 requestAnimationFrame 垂直刷新节奏渲染。
  if (solutionPlaybacks.size > 0) {
    scheduleNextAnimationFrame();
  }
};

const scheduleNextAnimationFrame = (): void => {
  if (animationFrameId !== null || typeof window.requestAnimationFrame !== "function") {
    return;
  }

  animationFrameId = window.requestAnimationFrame(renderFrame);
};

const requestDraw = (): void => {
  if (animationFrameId !== null || !layout || typeof window === "undefined") {
    return;
  }

  scheduleNextAnimationFrame();
};

const clearDisturbanceMutationTimer = (record: DisturbanceRecoveryRecord): void => {
  if (record.mutationIntervalId !== null && typeof window !== "undefined") {
    window.clearInterval(record.mutationIntervalId);
    record.mutationIntervalId = null;
  }
};

const clearDisturbances = (): void => {
  for (const record of disturbanceRecords) {
    clearDisturbanceMutationTimer(record);

    if (typeof window !== "undefined") {
      window.clearTimeout(record.timeoutId);
    }
  }

  disturbanceRecords.clear();
  disturbanceCount.value = 0;
};

const getActiveDisturbances = (): readonly PixelMatrixDisturbanceSnapshot[] => {
  return Array.from(disturbanceRecords, ({ column, row }) => ({
    column,
    row,
  }));
};

const mutateDisturbance = (record: DisturbanceRecoveryRecord): void => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (
    columns <= 0 ||
    rows <= 0 ||
    record.row < 0 ||
    record.row >= rows ||
    record.column < 0 ||
    record.column >= columns
  ) {
    return;
  }

  const nextRadius = record.rippleRadius + RIPPLE_RADIUS_STEP;
  const radiusProgress = clamp(nextRadius / DISTURBANCE_MAX_SPREAD_RADIUS, 0, 1);
  const rippleOperations: PixelMatrixOperation[] = [];
  const nextRingCells: PixelMatrixDisturbanceSnapshot[] = [];

  // 先让上一环像素按概率衰减退去，半径越大退去概率越高，形成涟漪消散感。
  const fadeChance = clamp(RIPPLE_FADE_BASE_CHANCE + radiusProgress * RIPPLE_FADE_GROWTH, 0, 1);

  for (const cell of record.activeRingCells) {
    if (Math.random() < fadeChance) {
      rippleOperations.push({
        column: cell.column,
        row: cell.row,
        type: "single",
      });
    } else {
      nextRingCells.push(cell);
    }
  }

  if (nextRadius <= DISTURBANCE_MAX_SPREAD_RADIUS) {
    const scanRadius = Math.ceil(nextRadius + RIPPLE_HALF_BAND + RIPPLE_WOBBLE_AMPLITUDE);
    const minRow = Math.max(0, record.row - scanRadius);
    const maxRow = Math.min(rows - 1, record.row + scanRadius);
    const minColumn = Math.max(0, record.column - scanRadius);
    const maxColumn = Math.min(columns - 1, record.column + scanRadius);
    const spawnChance = clamp(
      1 - radiusProgress * RIPPLE_SPAWN_DECAY,
      RIPPLE_SPAWN_MIN_CHANCE,
      0.96,
    );
    const activeCellKeys = new Set<number>(
      nextRingCells.map((cell) => cell.row * columns + cell.column),
    );

    // 扫描环形区域并叠加低频角向起伏，使用单点翻转保持环带轮廓平滑、避免雪花噪点。
    for (let cellRow = minRow; cellRow <= maxRow; cellRow += 1) {
      const deltaRow = cellRow - record.row;

      for (let cellColumn = minColumn; cellColumn <= maxColumn; cellColumn += 1) {
        const deltaColumn = cellColumn - record.column;
        const distance = Math.hypot(deltaRow, deltaColumn);
        const angle = Math.atan2(deltaRow, deltaColumn);
        const radialWobble = Math.sin(angle * 3 + record.ripplePhase) * RIPPLE_WOBBLE_AMPLITUDE;
        const ringOffset = Math.abs(distance - (nextRadius + radialWobble));

        if (ringOffset > RIPPLE_HALF_BAND) {
          continue;
        }

        const key = cellRow * columns + cellColumn;

        if (activeCellKeys.has(key) || Math.random() >= spawnChance) {
          continue;
        }

        activeCellKeys.add(key);
        nextRingCells.push({
          column: cellColumn,
          row: cellRow,
        });
        rippleOperations.push({
          column: cellColumn,
          row: cellRow,
          type: "single",
        });
      }
    }
  }

  record.rippleRadius = nextRadius;
  record.activeRingCells = nextRingCells;

  if (rippleOperations.length === 0) {
    return;
  }

  // 记录涟漪扩散中每次施加的操作，到期时再次应用即可利用异或自反性精确恢复原图案。
  record.operations.push(...rippleOperations);
  const result = pixelMatrix.applyOperations(rippleOperations);

  if (result.changes.length === 0) {
    return;
  }

  updateStaticLayer(result.changes);
  requestDraw();
};

const clearRegrowTimer = (): void => {
  if (regrowIntervalId !== null && typeof window !== "undefined") {
    window.clearInterval(regrowIntervalId);
    regrowIntervalId = null;
  }
};

const clearErasedCells = (): void => {
  clearRegrowTimer();
  erasedCells.clear();
};

const stepRegrow = (): void => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (columns <= 0 || rows <= 0 || erasedCells.size === 0 || isSolutionPlaying.value) {
    clearRegrowTimer();
    return;
  }

  const initialRows = pixelMatrix.initialRows;
  const currentRows = pixelMatrix.currentRows;
  const pendingIndices: number[] = [];
  const toRegrow: number[] = [];

  for (const index of Array.from(erasedCells)) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    const isTargetLit = initialRows[row]?.charAt(column) === "1";
    const isCurrentlyLit = currentRows[row]?.charAt(column) === "1";

    if (!isTargetLit) {
      erasedCells.delete(index);
      continue;
    }

    if (isCurrentlyLit) {
      erasedCells.delete(index);
      continue;
    }

    pendingIndices.push(index);

    let hasOrthogonalNeighbor = false;
    let hasDiagonalNeighbor = false;

    for (const [rowOffset, columnOffset, isOrthogonal] of REGROW_NEIGHBORS) {
      const neighborRow = row + rowOffset;
      const neighborColumn = column + columnOffset;

      if (
        neighborRow < 0 ||
        neighborRow >= rows ||
        neighborColumn < 0 ||
        neighborColumn >= columns
      ) {
        continue;
      }

      if (currentRows[neighborRow]?.charAt(neighborColumn) === "1") {
        if (isOrthogonal) {
          hasOrthogonalNeighbor = true;
          break;
        }

        hasDiagonalNeighbor = true;
      }
    }

    // 优先从与原有剩余图案相邻的边界随机向缺口蔓延，模拟有机自愈扩散。
    if (hasOrthogonalNeighbor && Math.random() < REGROW_ORTHOGONAL_CHANCE) {
      toRegrow.push(index);
    } else if (
      !hasOrthogonalNeighbor &&
      hasDiagonalNeighbor &&
      Math.random() < REGROW_DIAGONAL_CHANCE
    ) {
      toRegrow.push(index);
    }
  }

  // 若整块图案被完全擦成孤岛（无任何相邻已填充像素），随机萌发种子确保最终能填满。
  if (toRegrow.length === 0 && pendingIndices.length > 0) {
    let seededAny = false;

    for (const index of pendingIndices) {
      if (Math.random() < REGROW_ISLAND_SEED_CHANCE) {
        toRegrow.push(index);
        seededAny = true;
      }
    }

    if (!seededAny) {
      const fallbackIndex = pendingIndices[Math.floor(Math.random() * pendingIndices.length)];

      if (fallbackIndex !== undefined) {
        toRegrow.push(fallbackIndex);
      }
    }
  }

  if (toRegrow.length === 0) {
    if (erasedCells.size === 0) {
      clearRegrowTimer();
    }

    return;
  }

  const regrowOperations: PixelMatrixOperation[] = toRegrow.map((cellIndex) => ({
    column: cellIndex % columns,
    row: Math.floor(cellIndex / columns),
    type: "single",
  }));

  for (const cellIndex of toRegrow) {
    erasedCells.delete(cellIndex);
  }

  const result = pixelMatrix.applyOperations(regrowOperations);

  if (result.changes.length > 0) {
    updateStaticLayer(result.changes);
    requestDraw();
  }

  if (erasedCells.size === 0) {
    clearRegrowTimer();
  }
};

const ensureRegrowTimer = (): void => {
  if (
    regrowIntervalId !== null ||
    typeof window === "undefined" ||
    erasedCells.size === 0 ||
    isSolutionPlaying.value
  ) {
    return;
  }

  regrowIntervalId = window.setInterval(() => {
    stepRegrow();
  }, REGROW_INTERVAL_MS);
};

const recoverDisturbance = (record: DisturbanceRecoveryRecord): void => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (columns <= 0 || rows <= 0 || record.operations.length === 0) {
    return;
  }

  const initialRows = pixelMatrix.initialRows;
  const currentRows = pixelMatrix.currentRows;
  const visitedIndices = new Set<number>();
  const restoreOperations: PixelMatrixOperation[] = [];

  // 到期时不盲目反向翻转，而是直接将涟漪触及的像素设回原图应有状态。
  for (const operation of record.operations) {
    if (
      operation.row < 0 ||
      operation.row >= rows ||
      operation.column < 0 ||
      operation.column >= columns
    ) {
      continue;
    }

    const index = operation.row * columns + operation.column;

    if (visitedIndices.has(index)) {
      continue;
    }

    visitedIndices.add(index);

    const isTargetLit = initialRows[operation.row]?.charAt(operation.column) === "1";
    const isCurrentlyLit = currentRows[operation.row]?.charAt(operation.column) === "1";

    if (isTargetLit === isCurrentlyLit) {
      continue;
    }

    // 仍处于擦除待自愈队列中的原图案像素交由自愈扩散填充，其余像素直接归位。
    if (isTargetLit && erasedCells.has(index)) {
      continue;
    }

    restoreOperations.push({
      column: operation.column,
      row: operation.row,
      type: "single",
    });
  }

  if (restoreOperations.length === 0) {
    return;
  }

  const result = pixelMatrix.applyOperations(restoreOperations);

  if (result.changes.length === 0) {
    return;
  }

  updateStaticLayer(result.changes);
  requestDraw();
};

const scheduleDisturbanceRecovery = (
  row: number,
  column: number,
  operations: readonly PixelMatrixOperation[],
): void => {
  if (typeof window === "undefined") {
    return;
  }

  const delay = Number.isFinite(props.recoveryDelayMs)
    ? Math.max(0, props.recoveryDelayMs)
    : DEFAULT_RECOVERY_DELAY_MS;
  const record: DisturbanceRecoveryRecord = {
    activeRingCells: [],
    column,
    mutationIntervalId: null,
    operations: [...operations],
    ripplePhase: Math.random() * Math.PI * 2,
    rippleRadius: RIPPLE_INITIAL_RADIUS,
    row,
    timeoutId: 0,
  };

  if (
    !prefersReducedMotion &&
    delay > DISTURBANCE_MUTATION_INTERVAL_MS &&
    Math.random() < RIPPLE_TRIGGER_CHANCE
  ) {
    record.mutationIntervalId = window.setInterval(() => {
      mutateDisturbance(record);
    }, DISTURBANCE_MUTATION_INTERVAL_MS);
  }

  record.timeoutId = window.setTimeout(() => {
    clearDisturbanceMutationTimer(record);
    disturbanceRecords.delete(record);
    disturbanceCount.value = disturbanceRecords.size;
    recoverDisturbance(record);
  }, delay);

  disturbanceRecords.add(record);
  disturbanceCount.value = disturbanceRecords.size;
};

const computeFullScreenGrid = (
  viewportWidth: number,
  viewportHeight: number,
  patternColumns: number,
  patternRows: number,
): FullScreenGridMetrics => {
  const safePatternColumns = Math.max(1, patternColumns);
  const safePatternRows = Math.max(1, patternRows);
  const horizontalPadding =
    viewportWidth <= FULL_SCREEN_MOBILE_BREAKPOINT_CSS
      ? FULL_SCREEN_HORIZONTAL_PADDING_MOBILE_CSS
      : FULL_SCREEN_HORIZONTAL_PADDING_DESKTOP_CSS;
  const maxSloganWidth = Math.max(
    1,
    Math.min(viewportWidth - horizontalPadding * 2, FULL_SCREEN_MAX_CONTENT_WIDTH_CSS),
  );
  const maxSloganHeight = Math.max(1, viewportHeight);
  // 保持 slogan 原有的比例与尺寸约束，再以相同像素格尺寸铺满整个视口。
  const cellSizeCss = Math.max(
    0.5,
    Math.min(maxSloganWidth / safePatternColumns, maxSloganHeight / safePatternRows),
  );
  const columns = Math.max(safePatternColumns, Math.ceil(viewportWidth / cellSizeCss));
  const rows = Math.max(safePatternRows, Math.ceil(viewportHeight / cellSizeCss));
  const offsetColumn = Math.floor((columns - safePatternColumns) / 2);
  const offsetRow = Math.floor((rows - safePatternRows) / 2);

  return {
    columns,
    offsetColumn,
    offsetRow,
    rows,
  };
};

const embedPatternCentered = (
  pattern: readonly string[],
  patternColumns: number,
  metrics: FullScreenGridMetrics,
): readonly string[] => {
  const safePatternColumns = Math.max(1, patternColumns);
  const emptyRow = "0".repeat(metrics.columns);
  const leftPadding = "0".repeat(Math.max(0, metrics.offsetColumn));
  const rightPaddingLength = Math.max(
    0,
    metrics.columns - metrics.offsetColumn - safePatternColumns,
  );
  const rightPadding = "0".repeat(rightPaddingLength);

  return Array.from({ length: metrics.rows }, (_, rowIndex) => {
    const patternRowIndex = rowIndex - metrics.offsetRow;

    if (patternRowIndex < 0 || patternRowIndex >= pattern.length) {
      return emptyRow;
    }

    const sourceRow = pattern[patternRowIndex] ?? "";
    const normalizedRow =
      sourceRow.length >= safePatternColumns
        ? sourceRow.slice(0, safePatternColumns)
        : sourceRow.padEnd(safePatternColumns, "0");

    return `${leftPadding}${normalizedRow}${rightPadding}`;
  });
};

const resolveEffectiveMatrixInput = (): {
  columns: number;
  pattern: readonly string[];
} => {
  if (props.fullScreen && fullScreenGrid) {
    return {
      columns: fullScreenGrid.columns,
      pattern: embedPatternCentered(props.initialPattern, props.columns, fullScreenGrid),
    };
  }

  return {
    columns: props.columns,
    pattern: props.initialPattern,
  };
};

const resizeCanvas = (): void => {
  const gridElement = gridEl.value;
  const canvas = canvasEl.value;

  if (!gridElement || !canvas) {
    return;
  }

  const rect = gridElement.getBoundingClientRect();

  if (rect.width <= 0 || rect.height <= 0) {
    layout = null;
    return;
  }

  if (props.fullScreen) {
    const nextGrid = computeFullScreenGrid(
      rect.width,
      rect.height,
      props.columns,
      Math.max(1, props.initialPattern.length),
    );
    const gridChanged =
      !fullScreenGrid ||
      fullScreenGrid.columns !== nextGrid.columns ||
      fullScreenGrid.rows !== nextGrid.rows ||
      pixelMatrix.columns !== nextGrid.columns ||
      pixelMatrix.rowsCount !== nextGrid.rows;

    if (gridChanged) {
      fullScreenGrid = nextGrid;
      const shouldReplaySolve = !hasInitializedMatrix;
      prepareSolutionState(shouldReplaySolve);
    }
  }

  const columns = Math.max(1, pixelMatrix.columns);
  const rows = Math.max(1, pixelMatrix.rowsCount);
  const devicePixelRatio = clamp(window.devicePixelRatio || 1, 1, MAX_DEVICE_PIXEL_RATIO);
  const backingWidth = Math.max(1, Math.round(rect.width * devicePixelRatio));
  const backingHeight = Math.max(1, Math.round(rect.height * devicePixelRatio));
  const cursorLineWidth = clamp(Math.round(devicePixelRatio), 1, MAX_DEVICE_PIXEL_RATIO);

  if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }

  const nextCanvasContext = canvas.getContext("2d");

  if (!nextCanvasContext) {
    canvasContext = null;
    return;
  }

  nextCanvasContext.imageSmoothingEnabled = false;
  canvasContext = nextCanvasContext;

  if (!staticCanvas) {
    staticCanvas = document.createElement("canvas");
  }

  staticCanvas.width = backingWidth;
  staticCanvas.height = backingHeight;
  staticContext = staticCanvas.getContext("2d");

  if (!staticContext) {
    return;
  }

  staticContext.imageSmoothingEnabled = false;
  layout = {
    columnEdges: buildEdges(backingWidth, columns),
    cursorLineWidth,
    height: backingHeight,
    rowEdges: buildEdges(backingHeight, rows),
    width: backingWidth,
  };

  rebuildStaticLayer();
  requestDraw();

  if (pendingSolutionStart) {
    startInitialSolutionPlayback();
  }
};

const toggleAtIndex = (index: number): void => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (
    columns <= 0 ||
    rows <= 0 ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= columns * rows
  ) {
    return;
  }

  const row = Math.floor(index / columns);
  const column = index % columns;
  const operations: PixelMatrixOperation[] = [];

  // 将鼠标圆形半径范围内已填充的像素置为透明。
  const radiusSquared = CLEAR_AREA_RADIUS * CLEAR_AREA_RADIUS;

  for (let rowOffset = -CLEAR_AREA_RADIUS; rowOffset <= CLEAR_AREA_RADIUS; rowOffset += 1) {
    const targetRow = row + rowOffset;

    if (targetRow < 0 || targetRow >= rows) {
      continue;
    }

    const rowValue = pixelMatrix.currentRows[targetRow] ?? "";

    for (
      let columnOffset = -CLEAR_AREA_RADIUS;
      columnOffset <= CLEAR_AREA_RADIUS;
      columnOffset += 1
    ) {
      if (rowOffset * rowOffset + columnOffset * columnOffset > radiusSquared) {
        continue;
      }

      const targetColumn = column + columnOffset;

      if (targetColumn < 0 || targetColumn >= columns) {
        continue;
      }

      if (rowValue.charAt(targetColumn) === "1") {
        operations.push({
          column: targetColumn,
          row: targetRow,
          type: "single",
        });
      }
    }
  }

  const result = pixelMatrix.applyOperations(operations);

  for (const change of result.changes) {
    if (change.state === "0") {
      erasedCells.add(change.index);
    }
  }

  if (erasedCells.size > 0) {
    ensureRegrowTimer();
  }

  updateStaticLayer(result.changes);
  // 透明区域不写入恢复队列，改为由原有剩余图案随时间随机扩散回填；恢复定时器仅回收涟漪。
  scheduleDisturbanceRecovery(row, column, []);
  requestDraw();
};

const resolvePointerCellIndex = (event: MouseEvent, gridElement: HTMLElement): number | null => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (columns <= 0 || rows <= 0) {
    return null;
  }

  const rect = gridElement.getBoundingClientRect();

  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  const normalizedColumn = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  const normalizedRow = clamp((event.clientY - rect.top) / rect.height, 0, 1);
  const column = Math.min(columns - 1, Math.floor(normalizedColumn * columns));
  const row = Math.min(rows - 1, Math.floor(normalizedRow * rows));

  return row * columns + column;
};

const handleGridPointerMove = (event: PointerEvent): void => {
  if (
    event.pointerType === "touch" &&
    activeTouchPointerId !== null &&
    event.pointerId !== activeTouchPointerId
  ) {
    return;
  }

  const eventCurrentTarget = event.currentTarget;

  if (!(eventCurrentTarget instanceof HTMLElement)) {
    return;
  }

  const cellIndex = resolvePointerCellIndex(event, eventCurrentTarget);

  if (cellIndex === null) {
    lastHoveredCellIndex = null;
    return;
  }

  if (cellIndex === lastHoveredCellIndex) {
    return;
  }

  lastHoveredCellIndex = cellIndex;

  if (event.pointerType === "touch") {
    touchHasTriggeredDisturbance = true;
  }

  activeIndex.value = cellIndex;
  showFocusCursor.value = false;
  toggleAtIndex(cellIndex);
};

const handleGridPointerLeave = (event: PointerEvent): void => {
  if (event.pointerType === "touch" && event.pointerId === activeTouchPointerId) {
    activeTouchPointerId = null;
    touchHasTriggeredDisturbance = false;
  }

  lastHoveredCellIndex = null;
};

const handleGridPointerDown = (event: PointerEvent): void => {
  showFocusCursor.value = false;

  if (
    event.pointerType === "touch" &&
    activeTouchPointerId !== null &&
    event.pointerId !== activeTouchPointerId
  ) {
    return;
  }

  if (event.pointerType === "touch") {
    activeTouchPointerId = event.pointerId;
    touchHasTriggeredDisturbance = false;
    lastHoveredCellIndex = null;
  }

  requestDraw();
};

const handleGridPointerUp = (event: PointerEvent): void => {
  if (event.pointerType !== "touch") {
    return;
  }

  if (activeTouchPointerId !== null && event.pointerId !== activeTouchPointerId) {
    return;
  }

  const shouldTriggerTap = !touchHasTriggeredDisturbance;

  activeTouchPointerId = null;
  touchHasTriggeredDisturbance = false;
  lastHoveredCellIndex = null;

  if (!shouldTriggerTap) {
    return;
  }

  const eventCurrentTarget = event.currentTarget;

  if (!(eventCurrentTarget instanceof HTMLElement)) {
    return;
  }

  const cellIndex = resolvePointerCellIndex(event, eventCurrentTarget);

  if (cellIndex === null) {
    return;
  }

  activeIndex.value = cellIndex;
  showFocusCursor.value = false;
  toggleAtIndex(cellIndex);
};

const handleGridPointerCancel = (event: PointerEvent): void => {
  if (event.pointerType !== "touch") {
    return;
  }

  if (activeTouchPointerId !== null && event.pointerId !== activeTouchPointerId) {
    return;
  }

  activeTouchPointerId = null;
  touchHasTriggeredDisturbance = false;
  lastHoveredCellIndex = null;
};

const moveCursor = (rowOffset: number, columnOffset: number): void => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (columns <= 0 || rows <= 0) {
    return;
  }

  const currentIndex = clamp(activeIndex.value, 0, columns * rows - 1);
  const currentRow = Math.floor(currentIndex / columns);
  const currentColumn = currentIndex % columns;
  const nextRow = clamp(currentRow + rowOffset, 0, rows - 1);
  const nextColumn = clamp(currentColumn + columnOffset, 0, columns - 1);

  activeIndex.value = nextRow * columns + nextColumn;
};

const moveCursorToColumnEdge = (edge: "end" | "start"): void => {
  const columns = pixelMatrix.columns;
  const rows = pixelMatrix.rowsCount;

  if (columns <= 0 || rows <= 0) {
    return;
  }

  const currentIndex = clamp(activeIndex.value, 0, columns * rows - 1);
  const currentRow = Math.floor(currentIndex / columns);
  const nextColumn = edge === "start" ? 0 : columns - 1;

  activeIndex.value = currentRow * columns + nextColumn;
};

const handleGridKeydown = (event: KeyboardEvent): void => {
  let handled = true;

  switch (event.key) {
    case "ArrowUp":
      moveCursor(-1, 0);
      break;
    case "ArrowDown":
      moveCursor(1, 0);
      break;
    case "ArrowLeft":
      moveCursor(0, -1);
      break;
    case "ArrowRight":
      moveCursor(0, 1);
      break;
    case "Home":
      moveCursorToColumnEdge("start");
      break;
    case "End":
      moveCursorToColumnEdge("end");
      break;
    case "Enter":
    case " ":
      toggleAtIndex(activeIndex.value);
      break;
    default:
      handled = false;
      break;
  }

  if (handled) {
    showFocusCursor.value = true;
    requestDraw();
    event.preventDefault();
  }
};

const handleGridFocus = (): void => {
  hasFocus.value = true;
  requestDraw();
};

const handleGridBlur = (): void => {
  hasFocus.value = false;
  showFocusCursor.value = false;
  requestDraw();
};

const handleReset = (): void => {
  clearDisturbances();
  clearErasedCells();
  solutionPlaybacks.clear();
  solutionPlaybackCount.value = 0;
  pendingSolutionStart = false;
  isSolutionPlaying.value = false;
  pixelMatrix.reset();
  const { columns: effectiveColumns, pattern: effectivePattern } = resolveEffectiveMatrixInput();
  activeIndex.value = findInitialCursorIndex(effectivePattern, effectiveColumns);
  rebuildStaticLayer();
  requestDraw();
};

const handleReducedMotionChange = (event: MediaQueryListEvent): void => {
  prefersReducedMotion = event.matches;

  if (prefersReducedMotion) {
    for (const record of disturbanceRecords) {
      clearDisturbanceMutationTimer(record);
    }

    if (solutionPlaybacks.size > 0 || pendingSolutionStart) {
      completeSolutionImmediately();
      return;
    }
  }

  requestDraw();
};

const prepareSolutionState = (allowAutoSolve: boolean = props.autoSolve): void => {
  clearDisturbances();
  clearErasedCells();
  solutionPlaybacks.clear();
  solutionPlaybackCount.value = 0;
  pendingSolutionStart = false;
  lastHoveredCellIndex = null;
  showFocusCursor.value = false;
  isSolutionPlaying.value = false;
  solveOperationCount.value = 0;
  plannedSolutionOperations = [];

  const { columns: effectiveColumns, pattern: effectivePattern } = resolveEffectiveMatrixInput();
  const shouldAutoSolve = allowAutoSolve && props.autoSolve;

  pixelMatrix.initialize(effectivePattern, effectiveColumns, {
    startFromZero: shouldAutoSolve,
  });
  activeIndex.value = findInitialCursorIndex(effectivePattern, effectiveColumns);
  hasInitializedMatrix = true;

  if (shouldAutoSolve) {
    plannedSolutionOperations = buildWavefrontPlaybackOperations(
      pixelMatrix.initialRows,
      pixelMatrix.columns,
      Math.max(0, props.solveDurationMs),
      props.solveEasingExponent,
    );
    solveOperationCount.value = plannedSolutionOperations.length;

    if (plannedSolutionOperations.length > 0) {
      isSolutionPlaying.value = true;
      pendingSolutionStart = true;
    }
  }

  rebuildStaticLayer();
  requestDraw();

  if (pendingSolutionStart && layout) {
    startInitialSolutionPlayback();
  }
};

watch(
  () => activeIndex.value,
  () => {
    requestDraw();
  },
);

watch(
  () => [
    props.autoSolve,
    props.columns,
    props.fullScreen,
    props.solveDurationMs,
    props.solveEasingExponent,
    ...props.initialPattern,
  ],
  () => {
    // 全屏模式下等待 onMounted 测量视口后再初始化，避免以小尺寸预计算一次无用开屏解。
    if (props.fullScreen && !fullScreenGrid) {
      return;
    }

    prepareSolutionState();
  },
  { immediate: true },
);

onMounted(() => {
  palette = resolvePalette();

  if (typeof window.matchMedia === "function") {
    reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    prefersReducedMotion = reducedMotionQuery.matches;
    reducedMotionQuery.addEventListener("change", handleReducedMotionChange);
  }

  if (typeof ResizeObserver !== "undefined" && gridEl.value) {
    resizeObserver = new ResizeObserver(resizeCanvas);
    resizeObserver.observe(gridEl.value);
  }

  window.addEventListener("resize", resizeCanvas, { passive: true });
  resizeCanvas();
});

onBeforeUnmount(() => {
  if (animationFrameId !== null) {
    window.cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  window.removeEventListener("resize", resizeCanvas);
  resizeObserver?.disconnect();
  resizeObserver = null;
  reducedMotionQuery?.removeEventListener("change", handleReducedMotionChange);
  reducedMotionQuery = null;
  solutionPlaybacks.clear();
  solutionPlaybackCount.value = 0;
  pendingSolutionStart = false;
  plannedSolutionOperations = [];
  isSolutionPlaying.value = false;
  clearDisturbances();
  clearErasedCells();
});

defineExpose<PixelMatrixExposed>({
  getActiveDisturbances,
  reset: handleReset,
});
</script>

<style scoped>
.pixel-matrix {
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
}

.pixel-matrix--fullscreen {
  width: 100%;
  max-width: none;
  height: 100%;
  margin: 0;
}

.pixel-matrix__grid {
  position: relative;

  width: 100%;
  aspect-ratio: var(--matrix-aspect);

  outline: none;
  cursor: crosshair;
  touch-action: pan-y;
  user-select: none;
  -webkit-user-select: none;
}

.pixel-matrix--fullscreen .pixel-matrix__grid {
  width: 100%;
  height: 100%;
  aspect-ratio: auto;
}

.pixel-matrix__grid:focus-visible {
  outline: 2px solid rgba(var(--text-rgb), 0.55);
  outline-offset: 12px;
}

.pixel-matrix__canvas {
  position: absolute;
  inset: 0;

  display: block;
  width: 100%;
  height: 100%;

  pointer-events: none;
}

.pixel-matrix__status {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;

  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
