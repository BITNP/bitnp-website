import { computed, ref, shallowRef } from "vue";
import { defineStore } from "pinia";

export type PixelState = "0" | "1";

export type PixelMatrixOperationType = "cross" | "single";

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

export interface PixelApplyResult {
  changes: readonly PixelChange[];
  litCount: number;
}

export interface PixelMatrixInitializeOptions {
  startFromZero?: boolean;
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

export const applyScheduleEasing = (normalizedDistance: number, exponent: number = 2.2): number => {
  const safeProgress = Math.min(1, Math.max(0, normalizedDistance));
  const safeExponent = Number.isFinite(exponent) && exponent > 0 ? exponent : 1;

  // 距离到时间的逆函数：半径随时间按 r(t) = t^exponent 增长。
  // > 1 为由慢变快（链式反应），= 1 为匀速，< 1 为由快变慢。
  return safeProgress ** (1 / safeExponent);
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
  };
});
