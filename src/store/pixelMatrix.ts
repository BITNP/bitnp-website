import { computed, ref, shallowRef } from "vue";
import { defineStore } from "pinia";

export type PixelState = "0" | "1";

export type PixelMatrixOperationType = "cross" | "single";
export type PixelMatrixDisturbanceMode = PixelMatrixOperationType;

export interface PixelChange {
  index: number;
  previousState: PixelState;
  state: PixelState;
}

export interface PixelMatrixOperation {
  column: number;
  row: number;
  type: PixelMatrixOperationType;
}

export interface PixelMatrixScheduledOperation extends PixelMatrixOperation {
  timeMs: number;
}

export interface PixelMatrixScheduleCenter {
  column: number;
  row: number;
}

export interface PixelMatrixSolveResult {
  cheatCount: number;
  interactionCount: number;
  operations: readonly PixelMatrixOperation[];
}

export interface PixelMatrixEdgeSolveResult extends PixelMatrixSolveResult {
  edgeDisturbanceOperations: readonly PixelMatrixOperation[];
}

export interface PixelApplyResult {
  changes: readonly PixelChange[];
  litCount: number;
}

export interface PixelMatrixInitializeOptions {
  startFromZero?: boolean;
}

export interface PixelToggleResult {
  changes: readonly PixelChange[];
  column: number;
  litCount: number;
  row: number;
  toggledCount: number;
}

const NEIGHBOR_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const normalizePattern = (pattern: readonly string[], columns: number): string[] => {
  const safeColumns = Math.max(1, Math.floor(columns));
  const sourceRows = pattern.length > 0 ? pattern : [""];

  return sourceRows.map((row) => {
    let normalizedRow = "";

    for (let column = 0; column < safeColumns; column += 1) {
      normalizedRow += row[column] === "1" ? "1" : "0";
    }

    return normalizedRow;
  });
};

export const solvePixelMatrix = (
  sourcePattern: readonly string[],
  targetPattern: readonly string[],
  nextColumns: number,
): PixelMatrixSolveResult => {
  const columns = Math.max(1, Math.floor(nextColumns));
  const sourceRows = normalizePattern(sourcePattern, columns);
  const targetRows = normalizePattern(targetPattern, columns);
  const rowsCount = Math.max(sourceRows.length, targetRows.length, 1);
  const state = new Uint8Array(rowsCount * columns);
  const target = new Uint8Array(rowsCount * columns);

  for (let row = 0; row < rowsCount; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      state[index] = sourceRows[row]?.charAt(column) === "1" ? 1 : 0;
      target[index] = targetRows[row]?.charAt(column) === "1" ? 1 : 0;
    }
  }

  const operations: PixelMatrixOperation[] = [];
  let interactionCount = 0;
  let cheatCount = 0;

  const toggleCrossInState = (row: number, column: number): void => {
    for (const [rowOffset, columnOffset] of NEIGHBOR_OFFSETS) {
      const targetRow = row + rowOffset;
      const targetColumn = column + columnOffset;

      if (targetRow < 0 || targetRow >= rowsCount || targetColumn < 0 || targetColumn >= columns) {
        continue;
      }

      const index = targetRow * columns + targetColumn;
      state[index] = state[index] === 1 ? 0 : 1;
    }
  };

  // 从左向右逐列消元：通过下一列的操作修正当前列，不影响已经完成的列。
  for (let column = 0; column < columns - 1; column += 1) {
    for (let row = 0; row < rowsCount; row += 1) {
      const index = row * columns + column;

      if (state[index] === target[index]) {
        continue;
      }

      operations.push({
        column: column + 1,
        row,
        type: "cross",
      });
      interactionCount += 1;
      toggleCrossInState(row, column + 1);
    }
  }

  // 前 columns - 1 列已校正完毕，最右列仅允许使用单点作弊操作补齐。
  const lastColumn = columns - 1;

  for (let row = 0; row < rowsCount; row += 1) {
    const index = row * columns + lastColumn;

    if (state[index] === target[index]) {
      continue;
    }

    operations.push({
      column: lastColumn,
      row,
      type: "single",
    });
    state[index] = state[index] === 1 ? 0 : 1;
    cheatCount += 1;
  }

  return {
    cheatCount,
    interactionCount,
    operations,
  };
};

export const applyOperationsToPattern = (
  pattern: readonly string[],
  nextColumns: number,
  operations: readonly PixelMatrixOperation[],
): readonly string[] => {
  const columns = Math.max(1, Math.floor(nextColumns));
  const rows = normalizePattern(pattern, columns);
  const rowsCount = rows.length;
  const state = new Uint8Array(rowsCount * columns);

  for (let row = 0; row < rowsCount; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      state[row * columns + column] = rows[row]?.charAt(column) === "1" ? 1 : 0;
    }
  }

  const toggle = (row: number, column: number): void => {
    if (row < 0 || row >= rowsCount || column < 0 || column >= columns) {
      return;
    }

    const index = row * columns + column;
    state[index] = state[index] === 1 ? 0 : 1;
  };

  for (const operation of operations) {
    if (operation.type === "single") {
      toggle(operation.row, operation.column);
      continue;
    }

    for (const [rowOffset, columnOffset] of NEIGHBOR_OFFSETS) {
      toggle(operation.row + rowOffset, operation.column + columnOffset);
    }
  }

  let start = 0;

  return rows.map(() => {
    const rowCharacters: string[] = [];

    for (let column = 0; column < columns; column += 1) {
      rowCharacters.push(state[start + column] === 1 ? "1" : "0");
    }

    start += columns;
    return rowCharacters.join("");
  });
};

export const solvePixelMatrixWithLeftEdgePerturbations = (
  sourcePattern: readonly string[],
  targetPattern: readonly string[],
  nextColumns: number,
  edgeDisturbanceCount: number = 3,
  random: () => number = Math.random,
): PixelMatrixEdgeSolveResult => {
  const columns = Math.max(1, Math.floor(nextColumns));
  const rowsCount = Math.max(
    normalizePattern(sourcePattern, columns).length,
    normalizePattern(targetPattern, columns).length,
    1,
  );
  const candidateRows = Array.from({ length: rowsCount }, (_, row) => row);
  const safeEdgeCount = Math.min(
    candidateRows.length,
    Math.max(0, Math.floor(edgeDisturbanceCount)),
  );
  const normalizedRandom = (): number => {
    return Math.min(0.999999, Math.max(0, random()));
  };

  // 随机挑选最左列的不同行施加十字扰动，使开屏扩散波能够传播到最左侧。
  for (let index = 0; index < safeEdgeCount; index += 1) {
    const swapIndex = index + Math.floor(normalizedRandom() * (candidateRows.length - index));
    const currentRow = candidateRows[index];
    const swapRow = candidateRows[swapIndex];

    if (currentRow !== undefined && swapRow !== undefined) {
      candidateRows[index] = swapRow;
      candidateRows[swapIndex] = currentRow;
    }
  }

  const edgeDisturbanceOperations: readonly PixelMatrixOperation[] = candidateRows
    .slice(0, safeEdgeCount)
    .map((row) => ({
      column: 0,
      row,
      type: "cross",
    }));
  const perturbedSourcePattern = applyOperationsToPattern(
    sourcePattern,
    columns,
    edgeDisturbanceOperations,
  );
  const solveResult = solvePixelMatrix(perturbedSourcePattern, targetPattern, columns);

  return {
    cheatCount: solveResult.cheatCount,
    edgeDisturbanceOperations,
    interactionCount: solveResult.interactionCount + edgeDisturbanceOperations.length,
    operations: [...edgeDisturbanceOperations, ...solveResult.operations],
  };
};

export const scheduleOperationsFromCenter = (
  operations: readonly PixelMatrixOperation[],
  rowsCount: number,
  columns: number,
  durationMs: number,
  center?: PixelMatrixScheduleCenter,
): readonly PixelMatrixScheduledOperation[] => {
  const safeRows = Math.max(1, Math.floor(rowsCount));
  const safeColumns = Math.max(1, Math.floor(columns));
  const safeDuration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  const centerRow = center ? center.row : (safeRows - 1) / 2;
  const centerColumn = center ? center.column : (safeColumns - 1) / 2;
  const entries = operations.map((operation, index) => ({
    distance: Math.hypot(operation.row - centerRow, operation.column - centerColumn),
    index,
    operation,
  }));
  const maxDistance = entries.reduce((currentMaximum, entry) => {
    return Math.max(currentMaximum, entry.distance);
  }, 0);
  const safeMaxDistance = maxDistance > 0 ? maxDistance : 1;

  entries.sort((left, right) => {
    return (
      left.distance - right.distance ||
      left.operation.row - right.operation.row ||
      left.operation.column - right.operation.column ||
      left.index - right.index
    );
  });

  return entries.map(({ distance, operation }) => ({
    ...operation,
    timeMs: safeDuration === 0 ? 0 : (distance / safeMaxDistance) * safeDuration,
  }));
};

export const createRandomDisturbanceOperations = (
  centerIndex: number,
  rowsCount: number,
  columns: number,
  radius: number,
  mode: PixelMatrixDisturbanceMode,
  random: () => number = Math.random,
): readonly PixelMatrixOperation[] => {
  const safeRows = Math.max(1, Math.floor(rowsCount));
  const safeColumns = Math.max(1, Math.floor(columns));
  const safeRadius = Math.max(0, Math.floor(radius));
  const operationType: PixelMatrixOperationType = mode === "single" ? "single" : "cross";

  if (!Number.isInteger(centerIndex) || centerIndex < 0 || centerIndex >= safeRows * safeColumns) {
    return [];
  }

  const centerRow = Math.floor(centerIndex / safeColumns);
  const centerColumn = centerIndex % safeColumns;
  const candidates: PixelMatrixOperation[] = [];

  for (let row = centerRow - safeRadius; row <= centerRow + safeRadius; row += 1) {
    for (let column = centerColumn - safeRadius; column <= centerColumn + safeRadius; column += 1) {
      const isCenter = row === centerRow && column === centerColumn;
      const isInBounds = row >= 0 && row < safeRows && column >= 0 && column < safeColumns;

      if (!isCenter && isInBounds) {
        candidates.push({
          column,
          row,
          type: operationType,
        });
      }
    }
  }

  const normalizedRandom = (): number => {
    return Math.min(0.999999, Math.max(0, random()));
  };
  const requestedAdditionalCount = 10 + Math.floor(normalizedRandom() * 6);
  const additionalCount = Math.min(candidates.length, requestedAdditionalCount);

  // 使用部分 Fisher-Yates 洗牌随机选择额外扰动中心，避免产生重复坐标。
  for (let index = 0; index < additionalCount; index += 1) {
    const swapIndex = index + Math.floor(normalizedRandom() * (candidates.length - index));
    const currentCandidate = candidates[index];
    const swapCandidate = candidates[swapIndex];

    if (currentCandidate && swapCandidate) {
      candidates[index] = swapCandidate;
      candidates[swapIndex] = currentCandidate;
    }
  }

  return [
    {
      column: centerColumn,
      row: centerRow,
      type: operationType,
    },
    ...candidates.slice(0, additionalCount),
  ];
};

export const usePixelMatrixStore = defineStore("pixel-matrix", () => {
  const columns = ref<number>(0);
  const initialRows = shallowRef<readonly string[]>([]);
  const currentRows = shallowRef<readonly string[]>([]);

  const rowsCount = computed<number>(() => currentRows.value.length);
  const cellCount = computed<number>(() => columns.value * rowsCount.value);
  const litCount = computed<number>(() => {
    let count = 0;

    for (const row of currentRows.value) {
      for (const state of row) {
        if (state === "1") {
          count += 1;
        }
      }
    }

    return count;
  });
  const isInitial = computed<boolean>(() => {
    if (currentRows.value.length !== initialRows.value.length) {
      return false;
    }

    return currentRows.value.every((row, index) => row === initialRows.value[index]);
  });

  const initialize = (
    pattern: readonly string[],
    nextColumns: number,
    options?: PixelMatrixInitializeOptions,
  ): void => {
    const safeColumns = Math.max(1, Math.floor(nextColumns));
    const normalizedRows = normalizePattern(pattern, safeColumns);
    const startRows = options?.startFromZero
      ? normalizedRows.map(() => "0".repeat(safeColumns))
      : normalizedRows.slice();

    columns.value = safeColumns;
    initialRows.value = normalizedRows;
    currentRows.value = startRows;
  };

  const toggleCross = (index: number): PixelToggleResult | null => {
    const currentColumns = columns.value;
    const totalRows = currentRows.value.length;

    if (
      currentColumns <= 0 ||
      totalRows <= 0 ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= currentColumns * totalRows
    ) {
      return null;
    }

    const centerRow = Math.floor(index / currentColumns);
    const centerColumn = index % currentColumns;
    const nextRows = [...currentRows.value];
    const changes: PixelChange[] = [];
    let toggledCount = 0;

    // 依次翻转中心与上下左右像素，越界坐标直接跳过。
    for (const [rowOffset, columnOffset] of NEIGHBOR_OFFSETS) {
      const row = centerRow + rowOffset;
      const column = centerColumn + columnOffset;

      if (row < 0 || row >= totalRows || column < 0 || column >= currentColumns) {
        continue;
      }

      const rowCharacters = (nextRows[row] ?? "").split("");
      const previousState: PixelState = rowCharacters[column] === "1" ? "1" : "0";
      const nextState: PixelState = previousState === "1" ? "0" : "1";

      rowCharacters[column] = nextState;
      nextRows[row] = rowCharacters.join("");
      changes.push({
        index: row * currentColumns + column,
        previousState,
        state: nextState,
      });
      toggledCount += 1;
    }

    currentRows.value = nextRows;

    return {
      changes,
      column: centerColumn + 1,
      litCount: litCount.value,
      row: centerRow + 1,
      toggledCount,
    };
  };

  const reset = (): void => {
    currentRows.value = initialRows.value.slice();
  };

  const applyOperations = (operations: readonly PixelMatrixOperation[]): PixelApplyResult => {
    const currentColumns = columns.value;
    const totalRows = currentRows.value.length;

    if (currentColumns <= 0 || totalRows <= 0 || operations.length === 0) {
      return {
        changes: [],
        litCount: litCount.value,
      };
    }

    const totalCells = currentColumns * totalRows;
    const nextState = new Uint8Array(totalCells);
    const touchedCells = new Set<number>();

    for (let row = 0; row < totalRows; row += 1) {
      const rowValue = currentRows.value[row] ?? "";

      for (let column = 0; column < currentColumns; column += 1) {
        nextState[row * currentColumns + column] = rowValue.charAt(column) === "1" ? 1 : 0;
      }
    }

    const toggleCell = (row: number, column: number): void => {
      if (row < 0 || row >= totalRows || column < 0 || column >= currentColumns) {
        return;
      }

      const index = row * currentColumns + column;
      touchedCells.add(index);
      nextState[index] = nextState[index] === 1 ? 0 : 1;
    };

    for (const operation of operations) {
      if (operation.type === "single") {
        toggleCell(operation.row, operation.column);
        continue;
      }

      for (const [rowOffset, columnOffset] of NEIGHBOR_OFFSETS) {
        toggleCell(operation.row + rowOffset, operation.column + columnOffset);
      }
    }

    const changes: PixelChange[] = [];

    for (const index of touchedCells) {
      const row = Math.floor(index / currentColumns);
      const column = index % currentColumns;
      const previousState: PixelState = currentRows.value[row]?.charAt(column) === "1" ? "1" : "0";
      const state: PixelState = nextState[index] === 1 ? "1" : "0";

      if (previousState !== state) {
        changes.push({
          index,
          previousState,
          state,
        });
      }
    }

    if (changes.length > 0) {
      const nextRows = currentRows.value.map((row) => row.split(""));

      for (const change of changes) {
        const row = Math.floor(change.index / currentColumns);
        const column = change.index % currentColumns;
        const rowCharacters = nextRows[row];

        if (rowCharacters) {
          rowCharacters[column] = change.state;
        }
      }

      currentRows.value = nextRows.map((rowCharacters) => rowCharacters.join(""));
    }

    return {
      changes,
      litCount: litCount.value,
    };
  };

  return {
    applyOperations,
    cellCount,
    columns,
    currentRows,
    initialize,
    initialRows,
    isInitial,
    litCount,
    reset,
    rowsCount,
    toggleCross,
  };
});
