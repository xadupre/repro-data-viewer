import { toNumber } from "./analysis";
import {
  ColumnRef,
  Pipeline,
  PipelineColumn,
  PipelineTable,
  SOURCE_TABLE,
  parsePipeline,
  pipelineColumns,
  runPipelineTables,
} from "./pipeline";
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
  private pipeline: Pipeline = {
    version: 3,
    headers: { columnNames: false, rowLabels: false },
    steps: [],
  };
  private sourceColumns: number[] = [];
  private displayedColumns: number[] = [];
  private filteredRows: Int32Array | null = null;
  private activeTable = SOURCE_TABLE;
  private pipelineTables = new Map<string, PipelineTable>();
  private activeData: Table;
  private workingTable: Table;
  private resultEdits = false;
  private activeColumnNames = false;
  private activeRowLabels = false;
  private activePivot = false;
  private stepColumns: (PipelineColumn[] | null)[] = [];
  /** Last result of each SQL table, kept until the next successful run. */
  private sqlResults = new Map<string, Table>();
  /** Sort keys in sheet columns. */
  private sortKeys: { column: number; descending: boolean }[] = [];
  /** Sheet row of each display row when sorted. */
  private order: Int32Array | null = null;
  version = 0;

  constructor(
    readonly table: Table,
    options?: ViewOptions,
  ) {
    this.activeData = table;
    this.workingTable = table;
    this.configure(options ?? this.pipeline.headers);
  }

  get rowOffset(): number {
    return this.activeColumnNames && this.activeData.rows.length > 0 ? 1 : 0;
  }

  get columnOffset(): number {
    return this.activeRowLabels && this.sourceColumns.includes(0) ? 1 : 0;
  }

  get rowCount(): number {
    return (
      this.filteredRows?.length ??
      Math.max(0, this.activeData.rows.length - this.rowOffset)
    );
  }

  get columnCount(): number {
    return this.displayedColumns.length;
  }

  configure(options: ViewOptions): void {
    this.setPipeline({ ...this.pipeline, headers: options });
  }

  processing(): Pipeline {
    return parsePipeline(this.pipeline);
  }

  hasResultEdits(): boolean {
    return this.resultEdits;
  }

  editCell(row: number, column: number, value: unknown, version: number): void {
    if (version !== this.version)
      throw new Error(
        "The view changed. Select the cell again before editing.",
      );
    if (
      !Number.isSafeInteger(row) ||
      row < 0 ||
      row >= this.rowCount ||
      !Number.isSafeInteger(column) ||
      column < 0 ||
      column >= this.columnCount
    )
      throw new Error("Invalid cell coordinates.");
    if (
      value !== null &&
      typeof value !== "string" &&
      typeof value !== "boolean" &&
      !(typeof value === "number" && Number.isFinite(value))
    )
      throw new Error(
        "A cell must contain text, a finite number, a boolean or null.",
      );
    const sourceRow = this.sheetRow(row);
    const sourceColumn = this.sheetColumn(column);
    const data = { ...this.activeData, rows: [...this.activeData.rows] };
    const values = [...(data.rows[sourceRow] ?? [])];
    values[sourceColumn] = value;
    data.rows[sourceRow] = values;
    if (
      this.activeTable === SOURCE_TABLE &&
      this.activeData === this.workingTable
    )
      this.workingTable = data;
    else this.resultEdits = true;
    const result = this.pipelineTables.get(this.activeTable)!;
    this.pipelineTables.set(this.activeTable, { ...result, data });
    const keys = this.sortKeys;
    this.setTable(this.activeTable);
    this.sortKeys = keys;
    this.applySort();
  }

  exportTable(name: string): Table {
    const result = this.pipelineTables.get(name);
    if (!result) throw new Error(`Table "${name}" does not exist.`);
    let indices = result.columns.map((ref) => result.indices.get(ref)!);
    if (result.rowLabels && indices.includes(0))
      indices = [0, ...indices.filter((column) => column !== 0)];
    const offset = result.columnNames && result.data.rows.length ? 1 : 0;
    const count =
      result.rows?.length ?? Math.max(0, result.data.rows.length - offset);
    const rows: CellValue[][] = [];
    if (offset)
      rows.push(indices.map((column) => cell(result.data, 0, column)));
    for (let row = 0; row < count; row++) {
      const source =
        name === this.activeTable
          ? this.sheetRow(row)
          : (result.rows?.[row] ?? row + offset);
      rows.push(indices.map((column) => cell(result.data, source, column)));
    }
    return {
      name: name === SOURCE_TABLE ? this.table.name : name,
      rows,
      columnCount: indices.length,
    };
  }

  private evaluatePipeline(input: unknown) {
    const pipeline = parsePipeline(input);
    const previews: (PipelineColumn[] | null)[] = pipeline.steps.map(
      () => null,
    );
    const results = runPipelineTables(
      this.workingTable,
      pipeline,
      (index, output, boundStep) => {
        pipeline.steps[index] = boundStep;
        if (
          boundStep.type === "pivot" ||
          (boundStep.type === "columns" && "expression" in boundStep)
        )
          previews[index] = pipelineColumns(output);
      },
      this.sqlResults,
    );
    return { pipeline, results, previews };
  }

  validatePipeline(input: unknown): Pipeline {
    return this.evaluatePipeline(input).pipeline;
  }

  setPipeline(input: unknown): void {
    const { pipeline, results, previews } = this.evaluatePipeline(input);
    this.pipeline = pipeline;
    this.pipelineTables = results;
    this.stepColumns = previews;
    this.resultEdits = false;
    this.setTable(
      results.has(this.activeTable) ? this.activeTable : SOURCE_TABLE,
    );
  }

  setSqlResult(name: string, table: Table): void {
    this.sqlResults.set(name, table);
  }

  /** Table object of a result; it changes whenever the table content changes. */
  tableSnapshot(name: string): PipelineTable | undefined {
    return this.pipelineTables.get(name);
  }

  /** Columns and rows of a table, in source order, for the SQL engine. */
  sqlData(name: string): { columns: string[]; rows: CellValue[][] } {
    const result = this.pipelineTables.get(name);
    if (!result) throw new Error(`Table "${name}" does not exist.`);
    const indices = result.columns.map((ref) => result.indices.get(ref)!);
    const offset = result.columnNames && result.data.rows.length ? 1 : 0;
    const count =
      result.rows?.length ?? Math.max(0, result.data.rows.length - offset);
    const rows: CellValue[][] = [];
    for (let row = 0; row < count; row++) {
      const source = result.rows?.[row] ?? row + offset;
      rows.push(indices.map((column) => cell(result.data, source, column)));
    }
    return { columns: this.tableColumns(name), rows };
  }

  tableNames(): string[] {
    return [...this.pipelineTables.keys()];
  }

  /**
   * Unique column names of a table: their name when used, their letter
   * otherwise, with a numeric suffix for repeated names.
   */
  tableColumns(name: string): string[] {
    const result = this.pipelineTables.get(name);
    if (!result) throw new Error(`Table "${name}" does not exist.`);
    const used = new Set<string>();
    return result.columns.map((ref) => {
      const index = result.indices.get(ref)!;
      const value =
        result.columnNames && result.data.rows.length
          ? cell(result.data, 0, index)
          : null;
      const base =
        value === null || value === "" ? columnLetter(index) : String(value);
      // SQLite column names are case-insensitive.
      let unique = base;
      for (let suffix = 2; used.has(unique.toLowerCase()); suffix++)
        unique = `${base}_${suffix}`;
      used.add(unique.toLowerCase());
      return unique;
    });
  }

  selectedTable(): string {
    return this.activeTable;
  }

  isFiltered(): boolean {
    return this.filteredRows !== null;
  }

  isPivoted(): boolean {
    return this.activePivot;
  }

  stepPreviews(): (PipelineColumn[] | null)[] {
    return this.stepColumns;
  }

  setTable(name: string): void {
    const result = this.pipelineTables.get(name);
    if (!result) throw new Error(`Table "${name}" does not exist.`);
    if (this.activeTable !== name || this.activeData !== result.data)
      this.sortKeys = [];
    this.activeTable = name;
    this.activeData = result.data;
    this.activeColumnNames = result.columnNames;
    this.activeRowLabels = result.rowLabels;
    this.activePivot = result.pivoted;
    this.sourceColumns = result.columns.map((ref) => result.indices.get(ref)!);
    this.filteredRows = result.rows;
    this.displayedColumns = this.columnOffset
      ? this.sourceColumns.filter((column) => column !== 0)
      : this.sourceColumns;
    this.sortKeys = this.sortKeys.filter((key) =>
      this.displayedColumns.includes(key.column),
    );
    this.applySort();
  }

  sheetRow(row: number): number {
    return this.order ? this.order[row]! : row + this.rowOffset;
  }

  sheetColumn(column: number): number {
    return this.displayedColumns[column]!;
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

  columnReferences(): ColumnRef[] {
    const result = this.pipelineTables.get(this.activeTable)!;
    return result.columns.filter(
      (ref) => !this.columnOffset || result.indices.get(ref) !== 0,
    );
  }

  sourceTitles(): (ColumnTitle & { source: number })[] {
    return Array.from({ length: this.table.columnCount }, (_, source) => {
      const value = this.pipeline.headers.columnNames
        ? cell(this.table, 0, source)
        : null;
      return {
        source,
        name: value === null || value === "" ? null : String(value),
        letter: columnLetter(source),
      };
    });
  }

  corner(): string | null {
    return this.columnOffset ? this.columnName(0) : null;
  }

  sort(keys: SortKey[]): void {
    const seen = new Set<number>();
    const sortKeys: typeof this.sortKeys = [];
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
      sortKeys.push({ column, descending: key.descending === true });
    }
    this.sortKeys = sortKeys;
    this.applySort();
  }

  displaySort(): SortKey[] {
    return this.sortKeys.map((key) => ({
      column: this.displayedColumns.indexOf(key.column),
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
        values.push(cell(this.activeData, sheetRow, this.sheetColumn(column)));
      rows.push(values);
      labels?.push(cell(this.activeData, sheetRow, 0));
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
        cell(this.activeData, sheetRow, this.sheetColumn(column)),
      );
    });
  }

  /** Selected values, prefixed with their column names and row names when used. */
  valuesWithHeaders(selection: Selection): CellValue[][] {
    const values = this.values(selection);
    if (this.columnOffset) {
      const rows = this.expand(selection.rows, this.rowCount, "row");
      values.forEach((row, index) =>
        row.unshift(cell(this.activeData, this.sheetRow(rows[index]!), 0)),
      );
    }
    if (this.rowOffset) {
      const columns = this.expand(
        selection.columns,
        this.columnCount,
        "column",
      );
      const header = columns.map((column) =>
        cell(this.activeData, 0, this.sheetColumn(column)),
      );
      if (this.columnOffset) header.unshift(cell(this.activeData, 0, 0));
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
    const value = cell(this.activeData, 0, sheetColumn);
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
      this.order = this.filteredRows;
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
        const source = this.filteredRows
          ? this.filteredRows[row]!
          : row + offset;
        const value = cell(this.activeData, source, key.column);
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
    this.order = Int32Array.from(indices, (row) =>
      this.filteredRows ? this.filteredRows[row]! : row + offset,
    );
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
