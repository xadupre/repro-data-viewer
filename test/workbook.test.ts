import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import {
  createRangeWorkbook,
  createTable,
  detectHeaders,
  getSheetInfo,
  parseCsv,
  parseCellInput,
  readWorkbook,
  readWorkbookTables,
  SQL_SHEET,
  sqlFromTables,
  tableFromCsv,
  tablesFromJson,
  tablesFromWorkbook,
  toCsv,
  toMarkdownTable,
  toTabSeparated,
} from "../src/workbook";

test("parses typed cell edits and rejects non-cell JSON values", () => {
  for (const value of ["text", "", 0, 1.5, true, false, null])
    assert.equal(parseCellInput(JSON.stringify(value)), value);
  for (const input of ["{}", "[]", "1e400", "undefined", "unquoted text"])
    assert.throws(() => parseCellInput(input));
});

test("exports a range to an Excel workbook that can be read back", async () => {
  const exported = createRangeWorkbook("Sales", [
    ["Product", "Units"],
    ["Pen", 30],
    [null, true],
  ]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await exported.xlsx.writeBuffer());
  const tables = tablesFromWorkbook(workbook);

  assert.deepEqual(getSheetInfo(tables), [
    {
      name: "Sales",
      rows: 3,
      columns: 2,
      columnNames: ["Product", "Units"],
      rowLabels: false,
    },
  ]);
  assert.deepEqual(tables[0]!.rows, [
    ["Product", "Units"],
    ["Pen", 30],
    [null, true],
  ]);
});

test("formats values as tab-separated text and CSV", () => {
  assert.equal(
    toTabSeparated([
      ["x\ty", 3],
      ['say "hi"', null],
    ]),
    '"x\ty"\t3\n"say ""hi"""\t',
  );
  assert.equal(
    toCsv([
      ["a,b", 1],
      [null, true],
    ]),
    '"a,b",1\r\n,true\r\n',
  );
});

test("formats a selection as a Markdown table", () => {
  assert.equal(
    toMarkdownTable([
      ["Name", "Value"],
      ["A|B", 3],
      ["line 1\nline 2", "<b> & *literal*"],
    ]),
    "| Name | Value |\n| --- | --- |\n| A\\|B | 3 |\n| line 1<br>line 2 | &lt;b&gt; &amp; \\*literal\\* |",
  );
  assert.equal(toMarkdownTable([]), "");
});

test("converts JSON records, arrays and objects of arrays to tables", () => {
  const [records] = tablesFromJson(
    "results",
    JSON.stringify([
      { model: "a", ttfs_ms: 57.4, options: { warmup: 1 }, samples: [1, 2] },
      { model: "b", extra: true, options: { warmup: 2 } },
    ]),
  );
  assert.equal(records!.name, "results");
  assert.deepEqual(records!.rows, [
    ["model", "ttfs_ms", "options.warmup", "samples", "extra"],
    ["a", 57.4, 1, "[1,2]", null],
    ["b", null, 2, null, true],
  ]);
  assert.deepEqual(getSheetInfo([records!])[0]!.columnNames, [
    "model",
    "ttfs_ms",
    "options.warmup",
    "samples",
    "extra",
  ]);

  assert.deepEqual(
    tablesFromJson("x", '{"runs": [[1, "a"]], "names": ["p", null]}').map(
      ({ name, rows }) => [name, rows],
    ),
    [
      ["runs", [[1, "a"]]],
      ["names", [["value"], ["p"], [null]]],
    ],
  );
  assert.deepEqual(tablesFromJson("one", '{"a": 1}')[0]!.rows, [["a"], [1]]);
  assert.throws(() => tablesFromJson("bad", "{"), SyntaxError);
});

test("keeps literal JSON dots and backslashes distinct from nested paths", () => {
  const [table] = tablesFromJson(
    "records",
    JSON.stringify([
      { "a.b": 1, a: { b: 2 }, "a\\b": 3, "a\\.b": 4 },
      { a: { b: 5 }, "a.b": 6 },
    ]),
  );
  assert.deepEqual(table!.rows, [
    ["a\\.b", "a.b", "a\\\\b", "a\\\\\\.b"],
    [1, 2, 3, 4],
    [6, 5, null, null],
  ]);
  assert.deepEqual(getSheetInfo([table!])[0]!.columnNames, table!.rows[0]);
});

test("assigns unique Excel-compatible sheet names to JSON arrays", () => {
  const prefix = "x".repeat(31);
  const tables = tablesFromJson(
    "source",
    JSON.stringify({
      "a/b": [1],
      "a?b": [2],
      "a_b (2)": [3],
      A_B: [4],
      [prefix + "a"]: [5],
      [prefix + "b"]: [6],
    }),
  );
  assert.deepEqual(
    tables.map(({ name }) => name),
    ["a_b", "a_b (3)", "a_b (2)", "A_B (4)", prefix, "x".repeat(27) + " (2)"],
  );
  assert.deepEqual(
    tables.map(({ rows }) => rows[1]![0]),
    [1, 2, 3, 4, 5, 6],
  );
  const workbook = new ExcelJS.Workbook();
  for (const table of tables) workbook.addWorksheet(table.name);
  assert.equal(workbook.worksheets.length, tables.length);
});

test("reads worksheets from an Excel workbook fixture", async () => {
  const workbook = await readWorkbook(
    path.join(__dirname, "../../test/fixtures/viewer-test.xlsx"),
  );
  const tables = tablesFromWorkbook(workbook);

  assert.deepEqual(getSheetInfo(tables), [
    {
      name: "Sales",
      rows: 3,
      columns: 3,
      columnNames: ["Product", "Units", "Revenue"],
      rowLabels: false,
    },
  ]);
  assert.deepEqual(tables[0]!.rows, [
    ["Product", "Units", "Revenue"],
    ["Notebook", 12, 36.5],
    ["Pen", 30, 15],
  ]);
});

test("streams worksheet values without loading an ExcelJS workbook", async () => {
  for (const fixture of ["viewer-test.xlsx", "table-relationships.xlsx"]) {
    const file = path.join(__dirname, `../../test/fixtures/${fixture}`);
    const workbook = await readWorkbook(file);
    assert.deepEqual(
      await readWorkbookTables(file),
      tablesFromWorkbook(workbook),
    );
  }
});

test("reads saved SQL scripts from streamed worksheet tables", () => {
  assert.deepEqual(
    sqlFromTables([
      createTable(SQL_SHEET, [
        ["table", "source", "sql"],
        ["Filtered", "Sales", "SELECT * FROM Sales"],
      ]),
    ]),
    [
      {
        table: "Filtered",
        source: "Sales",
        sql: "SELECT * FROM Sales",
      },
    ],
  );
});

test("reports a clear error for an .xlsx file that is not a ZIP archive", async () => {
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "rdv-")),
    "report.xlsx",
  );
  fs.writeFileSync(file, "OptimizationReport(iterations=7)\n");
  await assert.rejects(readWorkbook(file), /is not an Excel workbook/);
  await assert.rejects(readWorkbookTables(file), /is not an Excel workbook/);
  fs.rmSync(path.dirname(file), { recursive: true });
});

test("reads worksheets with absolute and relative Excel table relationships", async () => {
  const workbook = await readWorkbook(
    path.join(__dirname, "../../test/fixtures/table-relationships.xlsx"),
  );
  const tables = tablesFromWorkbook(workbook);

  assert.deepEqual(
    tables.map(({ name, rows }) => [name, rows]),
    [
      [
        "Summary",
        [
          [
            "Prompt (tokens)",
            "Framework",
            "Decode estimated",
            "Mean decode (tok/s)",
          ],
          [128, "vllm", false, 143.5],
          [1024, "onnxruntime", true, null],
        ],
      ],
      [
        "Samples",
        [
          ["Prompt (tokens)", "Run", "Elapsed (ms)"],
          [128, 1, 208.25],
          [128, 2, 201.91],
        ],
      ],
    ],
  );
  assert.deepEqual(
    getSheetInfo(tables).map(({ columnNames }) => columnNames),
    [tables[0]!.rows[0], tables[1]!.rows[0]],
  );
});

test("keeps row and column offsets for a sparse worksheet", () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Sparse").getCell("C3").value = "value";
  workbook.addWorksheet("Empty");
  const tables = tablesFromWorkbook(workbook);

  assert.deepEqual(
    getSheetInfo(tables).map(({ rows, columns }) => [rows, columns]),
    [
      [3, 3],
      [0, 0],
    ],
  );
  assert.deepEqual(tables[0]!.rows, [[], [], [null, null, "value"]]);
});

test("reads a CSV fixture as a single text-only table", () => {
  const text = fs.readFileSync(
    path.join(__dirname, "../../test/fixtures/viewer-test.csv"),
    "utf8",
  );
  const table = tableFromCsv("viewer-test", text);

  assert.deepEqual(getSheetInfo([table]), [
    {
      name: "viewer-test",
      rows: 3,
      columns: 3,
      columnNames: ["id", "name", "comment"],
      rowLabels: false,
    },
  ]);
  assert.deepEqual(table.rows, [
    ["id", "name", "comment"],
    ["007", "Ada", 'multi\r\nline; "quoted"'],
    ["2", "Lin", null],
  ]);
});

test("parses CSV quoting, delimiters and line endings", () => {
  assert.deepEqual(parseCsv('a,"b,c"\nd,\re\tf'), [
    ["a", "b,c"],
    ["d", null],
    ["e\tf"],
  ]);
  assert.deepEqual(parseCsv("a\tb\n1\t2\n"), [
    ["a", "b"],
    ["1", "2"],
  ]);
  assert.deepEqual(parseCsv(""), []);
  assert.throws(() => parseCsv('a,"b'), /unterminated/);
});

test("detects column names and row names", () => {
  const both = createTable("Both", [
    [null, "2023", "2024"],
    ["Paris", 1, 2],
    ["Lyon", 3, 4],
  ]);

  // "2023" is numeric text, so the first row is not detected as names.
  assert.deepEqual(detectHeaders(both), {
    columnNames: null,
    rowLabels: false,
  });
  both.rows[0] = [null, "Y2023", "Y2024"];
  assert.deepEqual(detectHeaders(both), {
    columnNames: ["", "Y2023", "Y2024"],
    rowLabels: true,
  });
  assert.deepEqual(
    detectHeaders(
      createTable("Labels", [
        ["alpha", "1", 2.5],
        ["beta", "3", null],
      ]),
    ),
    { columnNames: null, rowLabels: true },
  );
  assert.deepEqual(
    detectHeaders(
      createTable("Numbers", [
        [1, 2],
        [3, 4],
      ]),
    ),
    { columnNames: null, rowLabels: false },
  );
  assert.deepEqual(
    detectHeaders(
      createTable("Duplicates", [
        ["a", "a"],
        ["x", "y"],
      ]),
    ),
    { columnNames: null, rowLabels: false },
  );
});
