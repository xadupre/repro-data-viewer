import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { createSqlEngine } from "../src/sql";
import { SheetView } from "../src/view";
import { WorkbookView } from "../src/workbook-view";
import { tablePipeline } from "../src/pipeline";
import {
  SQL_SHEET,
  createTable,
  sqlFromWorkbook,
  tablesFromWorkbook,
} from "../src/workbook";

function fixture() {
  const view = new SheetView(
    createTable("Sales", [
      ["Product", "Units"],
      ["Pen", 3],
      ["Book", 1],
    ]),
    { columnNames: true, rowLabels: true },
  );
  const pipeline = {
    version: 3,
    headers: { columnNames: true, rowLabels: true },
    steps: [
      {
        type: "filter",
        enabled: true,
        source: "$source",
        output: { mode: "create", name: "Filtered" },
        expression: "Units > 1",
      },
    ],
  };
  view.setPipeline(pipeline);
  return { view, pipeline, workbook: new WorkbookView(["Sales"], () => view) };
}

test("saves all visible tables with headers, row labels and displayed sorting", async () => {
  const { view, workbook } = fixture();
  view.sort([{ column: 0, descending: false }]);
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.load(await workbook.workbook().xlsx.writeBuffer());
  assert.deepEqual(
    tablesFromWorkbook(saved).map(({ name, rows }) => ({
      name,
      rows,
    })),
    [
      {
        name: "Sales",
        rows: [
          ["Product", "Units"],
          ["Book", 1],
          ["Pen", 3],
        ],
      },
      {
        name: "Filtered",
        rows: [
          ["Product", "Units"],
          ["Pen", 3],
        ],
      },
    ],
  );
  assert.equal(view.selectedTable(), "$source");
  assert.deepEqual(view.displaySort(), [{ column: 0, descending: false }]);
});

test("exports a projected derived table with row labels first and the active sort", () => {
  const { view, pipeline, workbook } = fixture();
  view.setPipeline({
    ...pipeline,
    steps: [
      { ...pipeline.steps[0], expression: "Units > 0" },
      {
        type: "columns",
        enabled: true,
        source: "Filtered",
        output: { mode: "replace" },
        expression: "Units, Product",
      },
    ],
  });
  view.setTable("Filtered");
  view.sort([{ column: 0, descending: false }]);
  const tables = tablesFromWorkbook(workbook.workbook());
  assert.deepEqual(tables[1]!.rows, [
    ["Product", "Units"],
    ["Book", 1],
    ["Pen", 3],
  ]);
  assert.deepEqual(tables[0]!.rows, view.table.rows);
  assert.equal(view.selectedTable(), "Filtered");
});

test("removes originals and derived tables only from the viewer and saved workbook", () => {
  const { view, pipeline, workbook } = fixture();
  workbook.remove("Sales", "$source");
  assert.deepEqual(
    tablesFromWorkbook(workbook.workbook()).map(({ name }) => name),
    ["Filtered"],
  );
  view.setPipeline(pipeline);
  assert.deepEqual(workbook.tables(), [
    { sheet: "Sales", table: "Filtered", original: false },
  ]);
  assert.equal(view.table.rows.length, 3);
  assert.throws(() => workbook.remove("Sales", "$source"), /does not exist/);
  workbook.remove("Sales", "Filtered");
  assert.deepEqual(workbook.tables(), []);
  assert.throws(() => workbook.workbook(), /No visible tables/);
  assert.deepEqual(view.tableNames(), ["$source", "Filtered"]);
});

test("replaying a replacement starts from unchanged source data", () => {
  const { view, pipeline } = fixture();
  const replacement = {
    ...pipeline,
    steps: pipeline.steps.map((step) => ({
      ...step,
      output: { mode: "replace" },
    })),
  };
  view.setPipeline(replacement);
  view.setPipeline(replacement);
  assert.deepEqual(view.exportTable("$source").rows, [
    ["Product", "Units"],
    ["Pen", 3],
  ]);
  view.setPipeline({
    ...replacement,
    steps: [{ ...replacement.steps[0], expression: "Units > 0" }],
  });
  assert.deepEqual(view.exportTable("$source").rows, [
    ["Product", "Units"],
    ["Pen", 3],
    ["Book", 1],
  ]);
  assert.deepEqual(view.table.rows, [
    ["Product", "Units"],
    ["Pen", 3],
    ["Book", 1],
  ]);
});

test("save keeps empty tables and assigns unique Excel-compatible names", () => {
  const views = new Map([
    ["a/b", new SheetView(createTable("a/b", []))],
    ["a?b", new SheetView(createTable("a?b", [["value"]]))],
  ]);
  const workbook = new WorkbookView([...views.keys()], (name) =>
    views.get(name)!,
  );
  const tables = tablesFromWorkbook(workbook.workbook());
  assert.deepEqual(
    tables.map(({ name }) => name),
    ["a_b", "a_b (2)"],
  );
  assert.deepEqual(
    tables.map(({ rows }) => rows),
    [[], [["value"]]],
  );
});

test("lists visible tables with their column names for SQL completion", () => {
  const { view, pipeline, workbook } = fixture();
  view.setPipeline({
    ...pipeline,
    steps: [
      ...pipeline.steps,
      {
        type: "columns",
        enabled: true,
        source: "Filtered",
        output: { mode: "replace" },
        expression: "Units",
      },
    ],
  });
  assert.deepEqual(workbook.sqlTables(), [
    { name: "Sales", kind: "sheet", columns: ["Product", "Units"] },
    { name: "Filtered", kind: "table", columns: ["Units"] },
  ]);
  view.configure({ columnNames: false, rowLabels: false });
  assert.deepEqual(workbook.sqlTables()[0], {
    name: "Sales",
    kind: "sheet",
    columns: ["A", "B"],
  });
});

function sqlWorkbook() {
  const views = new Map(
    [
      createTable("My Sales", [
        ["Product", "Units"],
        ["Pen", 3],
        ["Book", 1],
        ["Pen", 2],
      ]),
      createTable("Prices", [
        ["Product", "Price"],
        ["Pen", 1.5],
        ["Book", 12],
      ]),
    ].map((table) => {
      const view = new SheetView(table, {
        columnNames: true,
        rowLabels: false,
      });
      const pipeline = tablePipeline(view.processing());
      if (table.name === "My Sales")
        pipeline.tables.push({ source: "$source", name: "revenue" });
      view.setPipeline(pipeline);
      return [table.name, view];
    }),
  );
  const workbook = new WorkbookView(["My Sales", "Prices"], (sheet) =>
    views.get(sheet)!,
  );
  return { views, workbook };
}

test("runs SQL over the sheets with SQLite and keeps the script", () => {
  const { views, workbook } = sqlWorkbook();
  const sales = views.get("My Sales")!;
  const script = [
    'units = SELECT Product, sum(Units) AS units FROM "My Sales" GROUP BY Product;',
    "revenue = SELECT u.Product, u.units * p.Price AS revenue",
    "FROM units u JOIN Prices p ON p.Product = u.Product ORDER BY revenue DESC",
  ].join("\n");
  assert.deepEqual(workbook.describeSql("My Sales", "revenue", script), [
    { name: "units", columns: ["Product", "units"] },
    { name: "revenue", columns: ["Product", "revenue"] },
  ]);
  assert.deepEqual(
    workbook.describeSql("My Sales", "revenue", "a = SELECT * FROM nowhere"),
    [],
  );
  workbook.runSql("My Sales", "revenue", script);
  assert.deepEqual(sales.exportTable("revenue").rows, [
    ["Product", "revenue"],
    ["Book", 12],
    ["Pen", 7.5],
  ]);
  assert.equal(
    tablePipeline(sales.processing()).tables.find(
      (target) => target.name === "revenue",
    )?.sql,
    script,
  );
  assert.deepEqual(workbook.sqlTables()[1], {
    name: "revenue",
    kind: "table",
    columns: ["Product", "revenue"],
  });

  assert.equal(sales.selectedTable(), "$source");
  sales.editCell(1, 1, 10, sales.version);
  workbook.runSql("My Sales", "revenue", script);
  assert.deepEqual(sales.exportTable("revenue").rows[1], ["Book", 120]);

  assert.throws(
    () => workbook.runSql("My Sales", "revenue", "SELECT 1"),
    /expected name = <sql>/,
  );
  assert.throws(
    () => workbook.runSql("My Sales", "revenue", "r = SELECT * FROM revenue"),
    /no such table: revenue/,
  );
  assert.throws(
    () => workbook.runSql("My Sales", "revenue", 'r = DELETE FROM "My Sales"'),
    /read-only/,
  );
  assert.deepEqual(sales.exportTable("revenue").rows[1], ["Book", 120]);
  assert.deepEqual(workbook.runAllSql(), new Map());
});

test("runs PIVOT and ADD_COLUMN statements", () => {
  const { views, workbook } = sqlWorkbook();
  const script = [
    "priced = ADD_COLUMN(\"My Sales\", label, Product || '-' || Units);",
    "p = PIVOT(priced, (), Product, Units, sum)",
  ].join("\n");
  assert.deepEqual(workbook.describeSql("My Sales", "revenue", script), [
    { name: "priced", columns: ["Product", "Units", "label"] },
    { name: "p", columns: ["Book", "Pen"] },
  ]);
  workbook.runSql("My Sales", "revenue", script);
  assert.deepEqual(views.get("My Sales")!.exportTable("revenue").rows, [
    ["Book", "Pen"],
    [1, 5],
  ]);
});

test("keeps SQLite integers beyond the JavaScript safe range exact", () => {
  const engine = createSqlEngine();
  const result = engine.run([
    {
      name: "r",
      sql: "SELECT 9007199254740991 AS safe, 9007199254740993 AS big, -9223372036854775808 AS low, 1.5 AS real",
    },
  ]);
  assert.deepEqual(result.rows, [
    [9007199254740991, "9007199254740993", "-9223372036854775808", 1.5],
  ]);
});

test("saves SQL scripts in a very hidden sheet that is not read as data", async () => {
  const { workbook } = sqlWorkbook();
  workbook.runSql(
    "My Sales",
    "revenue",
    'r = SELECT count(*) AS n FROM "My Sales"',
  );
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.load(await workbook.workbook().xlsx.writeBuffer());
  assert.equal(saved.getWorksheet(SQL_SHEET)!.state, "veryHidden");
  assert.deepEqual(
    tablesFromWorkbook(saved).map(({ name, rows }) => [name, rows.length]),
    [
      ["My Sales", 4],
      ["revenue", 2],
      ["Prices", 3],
    ],
  );
  assert.deepEqual(sqlFromWorkbook(saved), [
    {
      table: "revenue",
      source: "My Sales",
      sql: 'r = SELECT count(*) AS n FROM "My Sales"',
    },
  ]);
});
