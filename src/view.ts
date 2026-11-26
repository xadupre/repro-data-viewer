import { toNumber } from "./analysis";
import { CellValue, Table, cell, columnLetter } from "./workbook";

/** Inclusive interval of display rows or columns. */
export type Interval = [number, number];

/** A selection made of whole intervals of display rows and display columns. */
export interface Selection {
  rows: Interval[];
  columns: Interval[];
}

export interface ViewOptions {
  columnNames: boolean;
  rowLabels: boolean;
}

/** Sort key in display coordinates. */
export interface SortKey {
  column: number;
  descending: boolean;
}

export interface ColumnTitle {
  name: string | null;
  letter: string;
}

export interface Block {
  startRow: number;
  startColumn: number;
  columnCount: number;
  rows: CellValue[][];
  labels: CellValue[] | null;
  sheetRows: number[];
}

const maxBlockCells = 200_000;
const maxSelectionCells = 20_000_000;

/**
 * Key such that ordinal comparison gives a case-insensitive natural order
 * ("item 2" before "item 10"), much faster than a numeric Intl.Collator.
 */
export function naturalKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, (digits) => {
    const trimmed = digits.replace(/^0+(?=\d)/, "");
    return String(trimmed.length).padStart(4, "0") + trimmed;
  });
}

/**
 * Maps display coordinates, which exclude the rows and columns used as names
 * and follow the current sort order, to sheet coordinates.
 */
export class SheetView {
  private options: ViewOptions = { columnNames: false, rowLabels: false };
  /** Sort keys in sheet columns. */
  private sortKeys: { column: number; descending: boolean }[] = [];
  /** Sheet row of each display row when sorted. */
  private order: Int32Array | null = null;
  version = 0;

  constructor(
    readonly table: Table,
    options?: ViewOptions,
  ) {
    if (options) this.configure(options);
  }

  get rowOffset(): number {
    return this.options.columnNames && this.table.rows.length > 0 ? 1 : 0;
  }

  get columnOffset(): number {
    return this.options.rowLabels && this.table.columnCount > 0 ? 1 : 0;
  }

  get rowCount(): number {
    return Math.max(0, this.table.rows.length - this.rowOffset);
  }

  get columnCount(): number {
    return Math.max(0, this.table.columnCount - this.columnOffset);
  }

  configure(options: ViewOptions): void {
    this.options = { ...options };
    this.sortKeys = this.sortKeys.filter(
      (key) => key.column >= this.columnOffset,
    );
    this.applySort();
  }

  sheetRow(row: number): number {
    return this.order ? this.order[row]! : row + this.rowOffset;
  }

  sheetColumn(column: number): number {
    return column + this.columnOffset;
  }

  titles(): ColumnTitle[] {
    const titles: ColumnTitle[] = [];
    for (let column = 0; column < this.columnCount; column++) {
      const sheetColumn = this.sheetColumn(column);
      titles.push({
        name: this.columnName(sheetColumn),
        letter: columnLetter(sheetColumn),
      });
    }
    return titles;
  }

  corner(): string | null {
    return this.options.rowLabels ? this.columnName(0) : null;
  }

  sort(keys: SortKey[]): void {
    const seen = new Set<number>();
    this.sortKeys = [];
    for (const key of keys) {
      if (
        !Number.isSafeInteger(key.column) ||
        key.column < 0 ||
        key.column >= this.columnCount
      )
        throw new Error("Invalid sort column.");
      const column = this.sheetColumn(key.column);
      if (seen.has(column)) continue;
      seen.add(column);
      this.sortKeys.push({ column, descending: key.descending === true });
    }
    this.applySort();
  }

  displaySort(): SortKey[] {
    return this.sortKeys.map((key) => ({
      column: key.column - this.columnOffset,
      descending: key.descending,
    }));
  }

  block(
    startRow: number,
    rowCount: number,
    startColumn: number,
    columnCount: number,
  ): Block {
    for (const value of [startRow, rowCount, startColumn, columnCount])
      if (!Number.isSafeInteger(value) || value < 0)
        throw new Error("Invalid block.");
    if (rowCount * columnCount > maxBlockCells)
      throw new Error("Requested block is too large.");
    const endRow = Math.min(this.rowCount, startRow + rowCount);
    const endColumn = Math.min(this.columnCount, startColumn + columnCount);
    const rows: CellValue[][] = [];
    const labels: CellValue[] | null = this.columnOffset ? [] : null;
    const sheetRows: number[] = [];
    for (let row = startRow; row < endRow; row++) {
      const sheetRow = this.sheetRow(row);
      const values: CellValue[] = [];
      for (let column = startColumn; column < endColumn; column++)
        values.push(cell(this.table, sheetRow, this.sheetColumn(column)));
      rows.push(values);
      labels?.push(cell(this.table, sheetRow, 0));
      sheetRows.push(sheetRow);
    }
    return {
      startRow,
      startColumn,
      columnCount: Math.max(0, endColumn - startColumn),
      rows,
      labels,
      sheetRows,
    };
  }

  /** Values of the selected cells, in display order. */
  values(selection: Selection): CellValue[][] {
    const rows = this.expand(selection.rows, this.rowCount, "row");
    const columns = this.expand(selection.columns, this.columnCount, "column");
    if (rows.length * columns.length > maxSelectionCells)
      throw new Error("Selection is too large.");
    return rows.map((row) => {
      const sheetRow = this.sheetRow(row);
      return columns.map((column) =>
        cell(this.table, sheetRow, this.sheetColumn(column)),
      );
    });
  }

  /** Selected values, prefixed with their column names and row names when used. */
  valuesWithHeaders(selection: Selection): CellValue[][] {
    const values = this.values(selection);
    if (this.columnOffset) {
      const rows = this.expand(selection.rows, this.rowCount, "row");
      values.forEach((row, index) =>
        row.unshift(cell(this.table, this.sheetRow(rows[index]!), 0)),
      );
    }
    if (this.rowOffset) {
      const columns = this.expand(
        selection.columns,
        this.columnCount,
        "column",
      );
      const header = columns.map((column) =>
        cell(this.table, 0, this.sheetColumn(column)),
      );
      if (this.columnOffset) header.unshift(cell(this.table, 0, 0));
      values.unshift(header);
    }
    return values;
  }

  /** Names of the selected columns: their name when used, their letter otherwise. */
  columnNames(selection: Selection): string[] {
    return this.expand(selection.columns, this.columnCount, "column").map(
      (column) => {
        const sheetColumn = this.sheetColumn(column);
        return this.columnName(sheetColumn) ?? columnLetter(sheetColumn);
      },
    );
  }

  private columnName(sheetColumn: number): string | null {
    if (!this.rowOffset) return null;
    const value = cell(this.table, 0, sheetColumn);
    return value === null || value === "" ? null : String(value);
  }

  private expand(intervals: Interval[], count: number, kind: string): number[] {
    if (!Array.isArray(intervals) || intervals.length === 0)
      throw new Error(`Empty ${kind} selection.`);
    const result: number[] = [];
    const seen = new Set<number>();
    for (const interval of intervals) {
      const [start, end] = Array.isArray(interval) ? interval : [];
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start! < 0 ||
        start! > end! ||
        end! >= count
      )
        throw new Error(`Invalid ${kind} selection.`);
      if (result.length + end! - start! + 1 > maxSelectionCells)
        throw new Error("Selection is too large.");
      for (let index = start!; index <= end!; index++)
        if (!seen.has(index)) {
          seen.add(index);
          result.push(index);
        }
    }
    return result;
  }

  private applySort(): void {
    this.version += 1;
    if (this.sortKeys.length === 0) {
      this.order = null;
      return;
    }
    const offset = this.rowOffset;
    const count = this.rowCount;
    // 0 = number, 1 = text, 2 = blank; blanks always sort last.
    const keys = this.sortKeys.map((key) => {
      const kinds = new Uint8Array(count);
      const numbers = new Float64Array(count);
      const texts: string[] = new Array<string>(count);
      for (let row = 0; row < count; row++) {
        const value = cell(this.table, row + offset, key.column);
        const number = typeof value === "boolean" ? null : toNumber(value);
        if (value === null || value === "") kinds[row] = 2;
        else if (number !== null) numbers[row] = number;
        else {
          kinds[row] = 1;
          texts[row] = naturalKey(String(value));
        }
      }
      return { kinds, numbers, texts, sign: key.descending ? -1 : 1 };
    });
    const indices = Array.from({ length: count }, (_, row) => row);
    indices.sort((a, b) => {
      for (const key of keys) {
        const kindA = key.kinds[a]!;
        const kindB = key.kinds[b]!;
        if (kindA !== kindB) {
          if (kindA === 2 || kindB === 2) return kindA - kindB;
          return (kindA - kindB) * key.sign;
        }
        if (kindA === 2) continue;
        const result =
          kindA === 0
            ? key.numbers[a]! - key.numbers[b]!
            : compareText(key.texts[a]!, key.texts[b]!);
        if (result !== 0) return result * key.sign;
      }
      return a - b;
    });
    this.order = Int32Array.from(indices, (row) => row + offset);
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
