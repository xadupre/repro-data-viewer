import * as fs from "node:fs/promises";
import ExcelJS from "exceljs";

export type CellValue = string | number | boolean | null;

export function parseCellInput(text: string): CellValue {
  const value: unknown = JSON.parse(text);
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;
  throw new Error(
    "Enter text in double quotes, a finite number, true, false or null.",
  );
}

/** A worksheet loaded in memory as plain values, cheaper than ExcelJS cells. */
export interface Table {
  name: string;
  rows: CellValue[][];
  columnCount: number;
}

export interface SheetInfo {
  name: string;
  rows: number;
  columns: number;
  /** Values of the first row when it looks like column names. */
  columnNames: string[] | null;
  /** True when the first column looks like row names. */
  rowLabels: boolean;
}

const maxLabelSampleRows = 1000;
export const numberPattern =
  /^\s*[-+]?(\d+([.,]\d*)?|[.,]\d+)([eE][-+]?\d+)?\s*%?\s*$/;

export function cell(table: Table, row: number, column: number): CellValue {
  return table.rows[row]?.[column] ?? null;
}

export function createTable(name: string, rows: CellValue[][]): Table {
  let columnCount = 0;
  for (const row of rows)
    if (row.length > columnCount) columnCount = row.length;
  return { name, rows, columnCount };
}

export async function readWorkbook(
  filePath: string,
): Promise<ExcelJS.Workbook> {
  await checkWorkbookSignature(filePath);
  const workbook = new ExcelJS.Workbook();
  // ExcelJS cannot resolve absolute table relationships; only cell values are used.
  await workbook.xlsx.readFile(filePath, { ignoreNodes: ["tableParts"] });
  return workbook;
}

export async function readWorkbookTables(filePath: string): Promise<Table[]> {
  await checkWorkbookSignature(filePath);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    sharedStrings: "cache",
    hyperlinks: "ignore",
    worksheets: "emit",
    styles: "cache",
  });
  const tables: Table[] = [];
  for await (const sheet of reader) {
    const name = streamedSheetName(reader, sheet);
    const rows: CellValue[][] = [];
    let columnCount = 0;
    for await (const row of sheet) {
      const values = Array.from({ length: row.cellCount }, (_, column) =>
        cellValue(row.getCell(column + 1).value),
      );
      rows[row.number - 1] = values;
      columnCount = Math.max(columnCount, values.length);
    }
    tables.push({
      name,
      rows: Array.from({ length: rows.length }, (_, row) =>
        Array.from(
          { length: columnCount },
          (_, column) => rows[row]?.[column] ?? null,
        ),
      ),
      columnCount,
    });
  }
  return tables;
}

function streamedSheetName(
  reader: ExcelJS.stream.xlsx.WorkbookReader,
  sheet: ExcelJS.stream.xlsx.WorksheetReader,
): string {
  const worksheet = sheet as ExcelJS.stream.xlsx.WorksheetReader & {
    id: number;
    name: string;
  };
  const metadata = reader as ExcelJS.stream.xlsx.WorkbookReader & {
    workbookRels?: { Id: string; Target: string }[];
    model: ExcelJS.WorkbookModel;
  };
  const modelSheets = metadata.model.sheets as (ExcelJS.WorksheetModel & {
    rId: string;
  })[];
  if (worksheet.name !== `Sheet${worksheet.id}`) return worksheet.name;
  const namedSheet = modelSheets.find((item) => item.name === worksheet.name);
  if (namedSheet) return namedSheet.name;
  const relationship = metadata.workbookRels?.find((item) => {
    const match = /(?:^|\/)sheet(\d+)\.xml$/.exec(item.Target);
    return match?.[1] === String(worksheet.id);
  });
  const name = modelSheets.find((item) => item.rId === relationship?.Id)?.name;
  if (!name)
    throw new Error(
      `Could not find the workbook name for worksheet ${worksheet.id}.`,
    );
  return name;
}

async function checkWorkbookSignature(filePath: string): Promise<void> {
  const handle = await fs.open(filePath, "r");
  const signature = Buffer.alloc(4);
  try {
    await handle.read(signature, 0, 4, 0);
  } finally {
    await handle.close();
  }
  if (!signature.equals(Buffer.from("PK\x03\x04", "latin1")))
    throw new Error(
      `${filePath} is not an Excel workbook: .xlsx files are ZIP archives but this file is not.`,
    );
}

/** Very hidden sheet holding the SQL scripts of the derived tables. */
export const SQL_SHEET = "_reprodataviewer_sql";
const sqlHeader = ["table", "source", "sql"];
const maxCellText = 32767;

/** SQL table saved in a workbook: sheet names of the table and its source. */
export interface SavedSql {
  table: string;
  source: string | null;
  sql: string;
}

/** `sql` refers to tables by index; `source` is the sheet it belongs to. */
export function createTablesWorkbook(
  tables: Table[],
  sql: { table: number; source: number | null; sql: string }[] = [],
): ExcelJS.Workbook {
  if (!tables.length) throw new Error("No visible tables to save.");
  const names = uniqueSheetNames(
    tables.map((table) => safeSheetName(table.name, "Table")),
  );
  const workbook = new ExcelJS.Workbook();
  tables.forEach((table, index) => {
    workbook.addWorksheet(names[index]!).addRows(table.rows);
  });
  if (sql.length) {
    const sheet = workbook.addWorksheet(SQL_SHEET, { state: "veryHidden" });
    sheet.addRow(sqlHeader);
    for (const item of sql) {
      if (item.sql.length > maxCellText)
        throw new Error(
          `The SQL of "${names[item.table]}" is longer than ${maxCellText} characters.`,
        );
      sheet.addRow([
        names[item.table]!,
        item.source === null ? null : names[item.source]!,
        item.sql,
      ]);
    }
  }
  return workbook;
}

export function sqlFromWorkbook(workbook: ExcelJS.Workbook): SavedSql[] {
  const sheet = workbook.getWorksheet(SQL_SHEET);
  if (!sheet) return [];
  const rows: CellValue[][] = [];
  sheet.eachRow((row, rowNumber) => {
    rows[rowNumber - 1] = [1, 2, 3].map((column) =>
      cellValue(row.getCell(column).value),
    );
  });
  return sqlFromRows(rows);
}

export function sqlFromTables(tables: Table[]): SavedSql[] {
  const table = tables.find(({ name }) => name === SQL_SHEET);
  return table ? sqlFromRows(table.rows) : [];
}

function sqlFromRows(rows: CellValue[][]): SavedSql[] {
  const result: SavedSql[] = [];
  rows.forEach((row, rowNumber) => {
    const [table, source, sql] = row;
    if (rowNumber === 0 || typeof table !== "string" || typeof sql !== "string")
      return;
    result.push({
      table,
      source: typeof source === "string" && source ? source : null,
      sql,
    });
  });
  return result;
}

export function tablesFromWorkbook(workbook: ExcelJS.Workbook): Table[] {
  return workbook.worksheets
    .filter((sheet) => sheet.name !== SQL_SHEET)
    .map((sheet) => {
      const columnCount = sheet.columnCount;
      const rows: CellValue[][] = Array.from(
        { length: sheet.rowCount },
        () => [],
      );
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        const values: CellValue[] = [];
        for (let column = 1; column <= columnCount; column++)
          values.push(cellValue(row.getCell(column).value));
        rows[rowNumber - 1] = values;
      });
      return { name: sheet.name, rows, columnCount };
    });
}

export function getSheetInfo(tables: Table[]): SheetInfo[] {
  return tables.map((table) => ({
    name: table.name,
    rows: table.rows.length,
    columns: table.columnCount,
    ...detectHeaders(table),
  }));
}

function labelText(value: CellValue): string | null {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    numberPattern.test(value)
  )
    return null;
  return value;
}

function isNumberLike(value: CellValue): boolean {
  if (value === null || typeof value === "number") return true;
  if (typeof value === "string")
    return value.trim() === "" || numberPattern.test(value);
  return false;
}

function allUnique(values: string[]): boolean {
  return new Set(values.map((value) => value.trim())).size === values.length;
}

/** Guesses whether the first row holds column names and the first column holds row names. */
export function detectHeaders(
  table: Table,
): Pick<SheetInfo, "columnNames" | "rowLabels"> {
  const rows = table.rows.length;
  const columns = table.columnCount;
  const value = (row: number, column: number) => cell(table, row, column);
  const corner = value(0, 0);
  const cornerEmpty = corner === null || String(corner).trim() === "";

  let columnNames: string[] | null = null;
  if (rows >= 2 && columns >= 1) {
    const names: string[] = [];
    for (let column = cornerEmpty ? 1 : 0; column < columns; column++) {
      const name = labelText(value(0, column));
      if (name === null) break;
      names.push(name);
    }
    const expected = columns - (cornerEmpty ? 1 : 0);
    if (expected > 0 && names.length === expected && allUnique(names))
      columnNames = cornerEmpty ? ["", ...names] : names;
  }

  let rowLabels = false;
  const firstDataRow = columnNames ? 1 : 0;
  const lastSampleRow = Math.min(rows, firstDataRow + maxLabelSampleRows);
  if (columns >= 2 && lastSampleRow - firstDataRow >= 1) {
    const labels: string[] = [];
    let otherColumnsNumeric = true;
    for (let row = firstDataRow; row < lastSampleRow; row++) {
      const label = labelText(value(row, 0));
      if (label === null) break;
      labels.push(label);
      for (let column = 1; otherColumnsNumeric && column < columns; column++)
        otherColumnsNumeric = isNumberLike(value(row, column));
    }
    rowLabels =
      labels.length === lastSampleRow - firstDataRow &&
      allUnique(labels) &&
      (columnNames ? cornerEmpty : otherColumnsNumeric);
  }
  return { columnNames, rowLabels };
}

export function columnLetter(index: number): string {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

export function toTabSeparated(rows: CellValue[][]): string {
  return toDelimited(rows, "\t");
}

export function toCsv(rows: CellValue[][]): string {
  return toDelimited(rows, ",") + "\r\n";
}

export function toMarkdownTable(rows: CellValue[][]): string {
  const columnCount = Math.max(0, ...rows.map((row) => row.length));
  if (columnCount === 0) return "";
  const formatRow = (row: CellValue[]) =>
    `| ${Array.from({ length: columnCount }, (_, column) =>
      markdownCell(row[column]),
    ).join(" | ")} |`;
  const separator = `| ${Array.from({ length: columnCount }, () => "---").join(" | ")} |`;
  return [
    formatRow(rows[0] ?? []),
    separator,
    ...rows.slice(1).map(formatRow),
  ].join("\n");
}

export function createRangeWorkbook(
  sheetName: string,
  rows: CellValue[][],
): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet(sheetName).addRows(rows);
  return workbook;
}

function toDelimited(rows: CellValue[][], delimiter: string): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          const text = value === null ? "" : String(value);
          return text.includes(delimiter) || /[\n\r"]/.test(text)
            ? `"${text.replaceAll('"', '""')}"`
            : text;
        })
        .join(delimiter),
    )
    .join(delimiter === "\t" ? "\n" : "\r\n");
}

function markdownCell(value: CellValue | undefined): string {
  return String(value ?? "")
    .replace(/([\\`*_{}()#+.!|])/g, "\\$1")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}

function cellValue(value: ExcelJS.CellValue | null | undefined): CellValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : String(value);
  if (value instanceof Date) return value.toISOString();
  if ("result" in value) return cellValue(value.result);
  if ("text" in value) return value.text;
  if ("richText" in value)
    return value.richText.map((item) => item.text).join("");
  if ("error" in value) return value.error;
  return String(value);
}

const csvDelimiters = [",", ";", "\t", "|"];

export function detectCsvDelimiter(text: string): string {
  const counts = new Map(csvDelimiters.map((delimiter) => [delimiter, 0]));
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && counts.has(char))
      counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let best = ",";
  for (const [delimiter, count] of counts)
    if (count > (counts.get(best) ?? 0)) best = delimiter;
  return best;
}

export function parseCsv(
  text: string,
  delimiter = detectCsvDelimiter(text),
): CellValue[][] {
  if (text.startsWith("\ufeff")) text = text.slice(1);
  const rows: CellValue[][] = [];
  let row: CellValue[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  const endField = () => {
    row.push(field === "" ? null : field);
    field = "";
    fieldStarted = false;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (char === '"' && field === "" && !fieldStarted) {
      quoted = true;
      fieldStarted = true;
    } else if (char === delimiter) {
      endField();
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      endRow();
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) throw new Error("CSV file has an unterminated quoted field.");
  if (fieldStarted || field !== "" || row.length > 0) endRow();
  return rows;
}

function safeSheetName(sheetName: string, fallback: string): string {
  return (
    sheetName
      .replace(/[\\/?*[\]:]/g, "_")
      .replace(/^'+|'+$/g, "")
      .slice(0, 31)
      .trim() || fallback
  );
}

export function tableFromCsv(sheetName: string, text: string): Table {
  return createTable(safeSheetName(sheetName, "CSV"), parseCsv(text));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonCell(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return value;
  return JSON.stringify(value);
}

/** Flattens nested objects into dotted keys; arrays are kept as JSON text. */
function flattenRecord(
  record: Record<string, unknown>,
  prefix: string,
  target: Map<string, CellValue>,
): void {
  for (const [key, value] of Object.entries(record)) {
    const name = prefix + key.replaceAll("\\", "\\\\").replaceAll(".", "\\.");
    if (isRecord(value) && Object.keys(value).length > 0)
      flattenRecord(value, `${name}.`, target);
    else target.set(name, jsonCell(value));
  }
}

function rowsFromJsonArray(items: unknown[]): CellValue[][] {
  if (items.length === 0) return [];
  if (items.every(isRecord)) {
    const columns = new Map<string, number>();
    const records = items.map((item) => {
      const flat = new Map<string, CellValue>();
      flattenRecord(item, "", flat);
      for (const key of flat.keys())
        if (!columns.has(key)) columns.set(key, columns.size);
      return flat;
    });
    const names = [...columns.keys()];
    return [
      names,
      ...records.map((flat) => names.map((name) => flat.get(name) ?? null)),
    ];
  }
  if (items.every(Array.isArray))
    return items.map((row) => (row as unknown[]).map(jsonCell));
  return [["value"], ...items.map((item) => [jsonCell(item)])];
}

function uniqueSheetNames(names: string[]): string[] {
  const reserved = new Set(names.map((name) => name.toLowerCase()));
  const used = new Set<string>();
  return names.map((name) => {
    let unique = name;
    if (used.has(unique.toLowerCase())) {
      let index = 2;
      do {
        const suffix = ` (${index++})`;
        unique = name.slice(0, 31 - suffix.length).trimEnd() + suffix;
      } while (
        used.has(unique.toLowerCase()) ||
        reserved.has(unique.toLowerCase())
      );
    }
    used.add(unique.toLowerCase());
    return unique;
  });
}

/**
 * Converts JSON into tables: an array becomes one table (objects give one row
 * each, with one column per key), an object whose values are all arrays gives
 * one table per key, any other object gives a single row.
 */
export function tablesFromJson(sheetName: string, text: string): Table[] {
  if (text.startsWith("\ufeff")) text = text.slice(1);
  const data: unknown = JSON.parse(text);
  const name = safeSheetName(sheetName, "JSON");
  if (Array.isArray(data)) return [createTable(name, rowsFromJsonArray(data))];
  if (isRecord(data)) {
    const entries = Object.entries(data);
    if (
      entries.length > 0 &&
      entries.every(([, value]) => Array.isArray(value))
    ) {
      const names = uniqueSheetNames(
        entries.map(([key]) => safeSheetName(key, name)),
      );
      return entries.map(([, value], index) =>
        createTable(names[index]!, rowsFromJsonArray(value as unknown[])),
      );
    }
    return [createTable(name, rowsFromJsonArray([data]))];
  }
  return [createTable(name, rowsFromJsonArray([data]))];
}
