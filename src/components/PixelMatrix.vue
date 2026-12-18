<template>
  <div class="pixel-matrix">
    <div
      ref="gridEl"
      class="pixel-matrix__grid"
      :style="gridStyle"
      role="application"
      tabindex="0"
      aria-roledescription="交互式像素矩阵"
      :aria-label="gridAriaLabel"
      :data-columns="pixelMatrix.columns"
      :data-disturbance-count="disturbanceCount"
      :data-rows="pixelMatrix.rowsCount"
      :data-lit-count="pixelMatrix.litCount"
      :data-solve-cheats="solveCheatCount"
      :data-solve-operations="solveOperationCount"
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

    <p class="pixel-matrix__status" role="status" aria-live="polite">
      {{ statusMessage }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { CSSProperties } from "vue";
import {
  createRandomCrossBrushOperations,
  scheduleOperationsFromCenter,
  solvePixelMatrix,
  usePixelMatrixStore,
} from "@/store/pixelMatrix";
import type {
  PixelChange,
  PixelMatrixOperation,
  PixelMatrixScheduledOperation,
  PixelState,
} from "@/store/pixelMatrix";

interface PixelMatrixProps {
  ariaLabel?: string;
  autoSolve?: boolean;
  columns: number;
  initialPattern: readonly string[];
  solveDurationMs?: number;
}

interface PixelMatrixExposed {
  getActiveDisturbances: () => readonly PixelMatrixDisturbanceSnapshot[];
  reset: () => void;
}

interface PixelMatrixDisturbanceSnapshot {
  column: number;
  expiresAt: number;
  row: number;
}

interface DisturbanceRecord extends PixelMatrixDisturbanceSnapshot {
  index: number;
  operations: readonly PixelMatrixOperation[];
  timeoutId: number;
}

interface MatrixGridStyle extends CSSProperties {
  "--matrix-aspect": string;
}

interface CanvasLayout {
  columnEdges: readonly number[];
  cursorLineWidth: number;
  gridLineWidth: number;
  height: number;
  rowEdges: readonly number[];
  width: number;
}

interface MatrixPalette {
  background: string;
  border: string;
  cellOff: string;
  cellOn: string;
  cursor: string;
}

interface CellRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

interface FlipAnimation {
  duration: number;
  fromState: PixelState;
  index: number;
  startedAt: number;
  toState: PixelState;
}

interface SolutionPlayback {
  nextIndex: number;
  operations: readonly PixelMatrixScheduledOperation[];
  startedAt: number;
}

const FLIP_DURATION_MS = 280;
const DISTURBANCE_RECOVERY_DELAY_MS = 2000;
const DISTURBANCE_BRUSH_RADIUS = 2;
const DISTURBANCE_BRUSH_SIZE = DISTURBANCE_BRUSH_RADIUS * 2 + 1;
const SOLUTION_START_DELAY_MS = 320;
const GRID_BORDER_WIDTH_CSS = 0.5;
const MAX_DEVICE_PIXEL_RATIO = 2;
const TARGET_FPS = 60;
const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
const FRAME_INTERVAL_TOLERANCE_MS = 2;

const DEFAULT_PALETTE: MatrixPalette = {
  background: "rgb(255, 253, 241)",
  border: "rgb(255, 253, 241)",
  cellOff: "rgb(255, 253, 241)",
  cellOn: "rgb(235, 132, 48)",
  cursor: "rgb(86, 47, 0)",
};

const props = withDefaults(defineProps<PixelMatrixProps>(), {
  ariaLabel: "BITNP 理念像素矩阵",
  autoSolve: false,
  solveDurationMs: 2400,
});

const pixelMatrix = usePixelMatrixStore();
const gridEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const activeIndex = ref<number>(0);
const statusMessage = ref<string>("");
const hasFocus = ref<boolean>(false);
const showFocusCursor = ref<boolean>(false);
const isSolutionPlaying = ref<boolean>(false);
const solveOperationCount = ref<number>(0);
const solveCheatCount = ref<number>(0);
const disturbanceCount = ref<number>(0);

const flipAnimations = new Map<number, FlipAnimation>();
const disturbanceRecords: DisturbanceRecord[] = [];

let palette: MatrixPalette = resolvePalette();
let canvasContext: CanvasRenderingContext2D | null = null;
let staticCanvas: HTMLCanvasElement | null = null;
let staticContext: CanvasRenderingContext2D | null = null;
let layout: CanvasLayout | null = null;
let animationFrameId: number | null = null;
let nextAnimationFrameTimestamp = 0;
let lastHoveredCellIndex: number | null = null;
let activeTouchPointerId: number | null = null;
let touchHasTriggeredDisturbance = false;
let plannedSolutionOperations: readonly PixelMatrixScheduledOperation[] = [];
let solutionPlayback: SolutionPlayback | null = null;
let pendingSolutionStart = false;
let resizeObserver: ResizeObserver | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let prefersReducedMotion = false;

function resolvePalette(): MatrixPalette {
  if (typeof window === "undefined") {
    return DEFAULT_PALETTE;
  }

  const rootStyle = getComputedStyle(document.documentElement);
  const readProperty = (property: string, fallback: string): string => {
    const value = rootStyle.getPropertyValue(property).trim();
    return value || fallback;
  };
  const background = readProperty("--bg", DEFAULT_PALETTE.background);

  return {
    background,
    border: background,
    cellOff: background,
    cellOn: readProperty("--matrix-cell-on", DEFAULT_PALETTE.cellOn),
    cursor: readProperty("--text-strong", DEFAULT_PALETTE.cursor),
  };
}

const clamp = (value: number, minimum: number, maximum: number): number => {
  return Math.min(maximum, Math.max(minimum, value));
};

const easeInOutCubic = (value: number): number => {
  const safeValue = clamp(value, 0, 1);

  if (safeValue < 0.5) {
    return 4 * safeValue ** 3;
  }

  return 1 - (-2 * safeValue + 2) ** 3 / 2;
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

const gridAriaLabel = computed<string>(() => {
  return `${props.ariaLabel}，${pixelMatrix.rowsCount} 行 ${pixelMatrix.columns} 列交互式像素矩阵。聚焦后可使用方向键移动，回车或空格翻转。`;
});

const getGridLineCoordinate = (edge: number, maximum: number, lineWidth: number): number => {
  const halfLineWidth = lineWidth / 2;

  if (edge <= 0) {
    return halfLineWidth;
  }

  if (edge >= maximum) {
    return Math.max(halfLineWidth, maximum - halfLineWidth);
  }

  // 奇数设备像素边框需要偏移半像素，避免抗锯齿造成半透明边缘。
  return edge + (lineWidth % 2 === 1 ? 0.5 : 0);
};

const drawGridLines = (currentLayout: CanvasLayout): void => {
  if (!canvasContext) {
    return;
  }

  canvasContext.save();
  canvasContext.beginPath();
  canvasContext.lineWidth = currentLayout.gridLineWidth;
  canvasContext.strokeStyle = palette.border;

  for (const edge of currentLayout.columnEdges) {
    const x = getGridLineCoordinate(edge, currentLayout.width, currentLayout.gridLineWidth);
    canvasContext.moveTo(x, 0);
    canvasContext.lineTo(x, currentLayout.height);
  }

  for (const edge of currentLayout.rowEdges) {
    const y = getGridLineCoordinate(edge, currentLayout.height, currentLayout.gridLineWidth);
    canvasContext.moveTo(0, y);
    canvasContext.lineTo(currentLayout.width, y);
  }

  canvasContext.stroke();
  canvasContext.restore();
};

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

const drawFlipCell = (
  animation: FlipAnimation,
  progress: number,
  currentLayout: CanvasLayout,
): void => {
  if (!canvasContext) {
    return;
  }

  const cellRect = getCellRect(animation.index, currentLayout);

  if (!cellRect) {
    return;
  }

  canvasContext.fillStyle = palette.background;
  canvasContext.fillRect(cellRect.x, cellRect.y, cellRect.width, cellRect.height);

  const easedProgress = easeInOutCubic(progress);
  const scaleX = Math.abs(Math.cos(Math.PI * easedProgress));
  const tileWidth = cellRect.width * scaleX;
  const state = progress < 0.5 ? animation.fromState : animation.toState;

  if (tileWidth > 0.01) {
    canvasContext.fillStyle = state === "1" ? palette.cellOn : palette.cellOff;
    canvasContext.fillRect(
      cellRect.x + (cellRect.width - tileWidth) / 2,
      cellRect.y,
      tileWidth,
      cellRect.height,
    );
  }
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

  // 先用与背景一致的熄灭色铺满，再只覆盖点亮像素，减少逐格分支绘制。
  staticContext.fillStyle = palette.cellOff;
  staticContext.fillRect(0, 0, layout.width, layout.height);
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

      staticContext.fillRect(x0, y0, x1 - x0, y1 - y0);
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
    staticContext.fillStyle = change.state === "1" ? palette.cellOn : palette.cellOff;
    staticContext.fillRect(cellRect.x, cellRect.y, cellRect.width, cellRect.height);
  }

  staticContext.restore();
};

const applySolutionOperations = (
  operations: readonly PixelMatrixOperation[],
  animationStartedAt: number,
  animate: boolean,
): void => {
  const result = pixelMatrix.applyOperations(operations);

  updateStaticLayer(result.changes);

  if (!animate) {
    return;
  }

  for (const change of result.changes) {
    flipAnimations.set(change.index, {
      duration: FLIP_DURATION_MS,
      fromState: change.previousState,
      index: change.index,
      startedAt: animationStartedAt,
      toState: change.state,
    });
  }
};

const finishSolutionPlayback = (): void => {
  solutionPlayback = null;
  pendingSolutionStart = false;
  isSolutionPlaying.value = false;

  if (solveOperationCount.value > 0) {
    statusMessage.value = `扩散完成，共应用 ${solveOperationCount.value} 次交互操作（含 ${solveCheatCount.value} 次单点修正）。`;
  }
};

const completeSolutionImmediately = (): void => {
  const remainingOperations = solutionPlayback
    ? solutionPlayback.operations.slice(solutionPlayback.nextIndex)
    : pendingSolutionStart
      ? plannedSolutionOperations
      : [];

  if (remainingOperations.length > 0) {
    applySolutionOperations(remainingOperations, performance.now(), false);
  }

  flipAnimations.clear();
  finishSolutionPlayback();
  requestDraw();
};

const startSolutionPlayback = (): void => {
  pendingSolutionStart = false;

  if (!props.autoSolve || plannedSolutionOperations.length === 0) {
    isSolutionPlaying.value = false;
    return;
  }

  if (prefersReducedMotion) {
    completeSolutionImmediately();
    return;
  }

  solutionPlayback = {
    nextIndex: 0,
    operations: plannedSolutionOperations,
    startedAt: performance.now() + SOLUTION_START_DELAY_MS,
  };
  isSolutionPlaying.value = true;
  nextAnimationFrameTimestamp = 0;
  scheduleNextAnimationFrame();
};

const advanceSolutionPlayback = (timestamp: number): void => {
  if (!solutionPlayback) {
    return;
  }

  const elapsed = timestamp - solutionPlayback.startedAt;
  const batch: PixelMatrixOperation[] = [];

  while (solutionPlayback.nextIndex < solutionPlayback.operations.length) {
    const operation = solutionPlayback.operations[solutionPlayback.nextIndex];

    if (!operation || operation.timeMs > elapsed) {
      break;
    }

    batch.push(operation);
    solutionPlayback.nextIndex += 1;
  }

  if (batch.length > 0) {
    applySolutionOperations(batch, timestamp, true);
  }

  if (solutionPlayback.nextIndex >= solutionPlayback.operations.length) {
    finishSolutionPlayback();
  }
};

const drawScene = (timestamp: number): boolean => {
  if (!canvasEl.value || !canvasContext || !layout || !staticCanvas) {
    return false;
  }

  canvasContext.setTransform(1, 0, 0, 1, 0, 0);
  canvasContext.clearRect(0, 0, canvasEl.value.width, canvasEl.value.height);
  canvasContext.drawImage(staticCanvas, 0, 0);

  let hasActiveAnimations = false;

  for (const animation of flipAnimations.values()) {
    const elapsed = Math.max(0, timestamp - animation.startedAt);
    const progress = Math.min(1, elapsed / animation.duration);

    if (progress >= 1) {
      flipAnimations.delete(animation.index);
      continue;
    }

    drawFlipCell(animation, progress, layout);
    hasActiveAnimations = true;
  }

  drawGridLines(layout);
  drawFocusCursor(layout);

  return hasActiveAnimations;
};

const renderFrame = (timestamp: number): void => {
  animationFrameId = null;

  if (
    (flipAnimations.size > 0 || solutionPlayback !== null) &&
    nextAnimationFrameTimestamp !== 0 &&
    timestamp + FRAME_INTERVAL_TOLERANCE_MS < nextAnimationFrameTimestamp
  ) {
    scheduleNextAnimationFrame();
    return;
  }

  if (solutionPlayback) {
    advanceSolutionPlayback(timestamp);
  }

  const hasActiveAnimations = drawScene(timestamp);

  // 动画期间按时间轴限帧，确保高刷新率屏幕仍以约 60 FPS 渲染。
  if (hasActiveAnimations || solutionPlayback !== null) {
    if (
      nextAnimationFrameTimestamp === 0 ||
      timestamp - nextAnimationFrameTimestamp > FRAME_INTERVAL_MS * 2
    ) {
      nextAnimationFrameTimestamp = timestamp + FRAME_INTERVAL_MS;
    } else {
      nextAnimationFrameTimestamp += FRAME_INTERVAL_MS;
    }

    scheduleNextAnimationFrame();
  } else {
    nextAnimationFrameTimestamp = 0;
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

const animatePixelChanges = (
  changes: readonly PixelChange[],
  startedAt: number = performance.now(),
): void => {
  if (changes.length === 0) {
    return;
  }

  if (prefersReducedMotion) {
    flipAnimations.clear();
    requestDraw();
    return;
  }

  for (const change of changes) {
    flipAnimations.set(change.index, {
      duration: FLIP_DURATION_MS,
      fromState: change.previousState,
      index: change.index,
      startedAt,
      toState: change.state,
    });
  }

  requestDraw();
};

const recoverDisturbance = (record: DisturbanceRecord): void => {
  const result = pixelMatrix.applyOperations(record.operations);

  if (result.changes.length === 0) {
    return;
  }

  updateStaticLayer(result.changes);
  animatePixelChanges(result.changes);
};

const scheduleDisturbanceRecovery = (
  index: number,
  row: number,
  column: number,
  operations: readonly PixelMatrixOperation[],
): void => {
  if (typeof window === "undefined") {
    return;
  }

  // 每次扰动独立记录零基坐标，并在固定时间后再次施加同一十字操作完成恢复。
  const record: DisturbanceRecord = {
    column,
    expiresAt: performance.now() + DISTURBANCE_RECOVERY_DELAY_MS,
    index,
    operations,
    row,
    timeoutId: 0,
  };

  record.timeoutId = window.setTimeout(() => {
    const recordIndex = disturbanceRecords.indexOf(record);

    if (recordIndex >= 0) {
      disturbanceRecords.splice(recordIndex, 1);
    }

    disturbanceCount.value = disturbanceRecords.length;
    recoverDisturbance(record);
  }, DISTURBANCE_RECOVERY_DELAY_MS);

  disturbanceRecords.push(record);
  disturbanceCount.value = disturbanceRecords.length;
};

const clearDisturbances = (): void => {
  for (const record of disturbanceRecords) {
    if (typeof window !== "undefined") {
      window.clearTimeout(record.timeoutId);
    }
  }

  disturbanceRecords.length = 0;
  disturbanceCount.value = 0;
};

const getActiveDisturbances = (): readonly PixelMatrixDisturbanceSnapshot[] => {
  return disturbanceRecords.map(({ column, expiresAt, row }) => ({
    column,
    expiresAt,
    row,
  }));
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

  const columns = Math.max(1, pixelMatrix.columns);
  const rows = Math.max(1, pixelMatrix.rowsCount);
  const devicePixelRatio = clamp(window.devicePixelRatio || 1, 1, MAX_DEVICE_PIXEL_RATIO);
  const backingWidth = Math.max(1, Math.round(rect.width * devicePixelRatio));
  const backingHeight = Math.max(1, Math.round(rect.height * devicePixelRatio));
  const gridLineWidth = Math.max(0.5, GRID_BORDER_WIDTH_CSS * devicePixelRatio);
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
    gridLineWidth,
    height: backingHeight,
    rowEdges: buildEdges(backingHeight, rows),
    width: backingWidth,
  };

  rebuildStaticLayer();
  requestDraw();

  if (pendingSolutionStart) {
    startSolutionPlayback();
  }
};

const toggleAtIndex = (index: number): void => {
  if (isSolutionPlaying.value) {
    return;
  }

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
  const operations = createRandomCrossBrushOperations(
    index,
    rows,
    columns,
    DISTURBANCE_BRUSH_RADIUS,
  );
  const result = pixelMatrix.applyOperations(operations);

  updateStaticLayer(result.changes);
  statusMessage.value = `已扰动第 ${row + 1} 行、第 ${column + 1} 列周围的 ${DISTURBANCE_BRUSH_SIZE}×${DISTURBANCE_BRUSH_SIZE} 区域，本次执行 ${operations.length} 个扰动中心。`;
  scheduleDisturbanceRecovery(index, row, column, operations);
  animatePixelChanges(result.changes);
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
  if (isSolutionPlaying.value) {
    return;
  }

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
  if (isSolutionPlaying.value || event.pointerType !== "touch") {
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
  if (isSolutionPlaying.value) {
    return;
  }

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
  if (isSolutionPlaying.value) {
    return;
  }

  clearDisturbances();
  flipAnimations.clear();
  pixelMatrix.reset();
  activeIndex.value = findInitialCursorIndex(props.initialPattern, props.columns);
  statusMessage.value = "已恢复初始图案。";
  rebuildStaticLayer();
  requestDraw();
};

const handleReducedMotionChange = (event: MediaQueryListEvent): void => {
  prefersReducedMotion = event.matches;

  if (prefersReducedMotion) {
    flipAnimations.clear();

    if (isSolutionPlaying.value && (solutionPlayback || pendingSolutionStart)) {
      completeSolutionImmediately();
      return;
    }
  }

  requestDraw();
};

const prepareSolutionState = (): void => {
  clearDisturbances();
  solutionPlayback = null;
  pendingSolutionStart = false;
  flipAnimations.clear();
  nextAnimationFrameTimestamp = 0;
  lastHoveredCellIndex = null;
  showFocusCursor.value = false;
  isSolutionPlaying.value = false;
  solveOperationCount.value = 0;
  solveCheatCount.value = 0;
  plannedSolutionOperations = [];

  pixelMatrix.initialize(props.initialPattern, props.columns, {
    startFromZero: props.autoSolve,
  });
  activeIndex.value = findInitialCursorIndex(props.initialPattern, props.columns);
  statusMessage.value = "";

  if (props.autoSolve) {
    const solveResult = solvePixelMatrix(
      pixelMatrix.currentRows,
      pixelMatrix.initialRows,
      pixelMatrix.columns,
    );

    solveOperationCount.value = solveResult.operations.length;
    solveCheatCount.value = solveResult.cheatCount;
    plannedSolutionOperations = scheduleOperationsFromCenter(
      solveResult.operations,
      pixelMatrix.rowsCount,
      pixelMatrix.columns,
      Math.max(0, props.solveDurationMs),
    );

    if (plannedSolutionOperations.length > 0) {
      isSolutionPlaying.value = true;
      pendingSolutionStart = true;
    }
  }

  rebuildStaticLayer();
  requestDraw();

  if (pendingSolutionStart && layout) {
    startSolutionPlayback();
  }
};

watch(
  () => activeIndex.value,
  () => {
    requestDraw();
  },
);

watch(
  () => [props.autoSolve, props.columns, props.solveDurationMs, ...props.initialPattern],
  () => {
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

  nextAnimationFrameTimestamp = 0;
  window.removeEventListener("resize", resizeCanvas);
  resizeObserver?.disconnect();
  resizeObserver = null;
  reducedMotionQuery?.removeEventListener("change", handleReducedMotionChange);
  reducedMotionQuery = null;
  solutionPlayback = null;
  pendingSolutionStart = false;
  plannedSolutionOperations = [];
  isSolutionPlaying.value = false;
  clearDisturbances();
  flipAnimations.clear();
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

.pixel-matrix__grid {
  position: relative;

  width: 100%;
  aspect-ratio: var(--matrix-aspect);

  outline: none;
  cursor: crosshair;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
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
