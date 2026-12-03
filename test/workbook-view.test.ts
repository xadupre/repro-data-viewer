import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { SheetView } from "../src/view";
import { WorkbookView } from "../src/workbook-view";
import { createTable, tablesFromWorkbook } from "../src/workbook";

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
    { name: "Sales", columns: ["Product", "Units"] },
    { name: "Filtered", columns: ["Units"] },
  ]);
  view.configure({ columnNames: false, rowLabels: false });
  assert.deepEqual(workbook.sqlTables()[0], {
    name: "Sales",
    columns: ["A", "B"],
  });
});
