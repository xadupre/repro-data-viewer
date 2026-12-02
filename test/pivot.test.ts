import assert from "node:assert/strict";
import test from "node:test";
import {
  Pipeline,
  SOURCE_TABLE,
  parsePipeline,
  runPipelineTables,
} from "../src/pipeline";
import { SheetView } from "../src/view";
import { createTable } from "../src/workbook";

const sales = () =>
  createTable("sales", [
    ["city", "year", "amount"],
    ["Paris", "2024", 10],
    ["Paris", "2024", "2,5"],
    ["Paris", "2025", null],
    ["Lyon", "2025", 4],
    ["Lyon", "2024", "bad"],
    ["Nice", "2025", 0],
  ]);

const recipe = (
  aggregate: "sum" | "mean" | "count" | "min" | "max",
): Pipeline =>
  parsePipeline({
    version: 3,
    headers: { columnNames: true, rowLabels: false },
    steps: [
      {
        type: "pivot",
        enabled: true,
        source: SOURCE_TABLE,
        output: { mode: "create", name: "Summary" },
        groupBy: [0],
        pivotColumn: 1,
        valueColumn: 2,
        aggregate,
      },
    ],
  });

test("pivots grouped data with all aggregations and missing combinations", () => {
  const expected = {
    sum: [
      [12.5, null],
      [null, 4],
      [null, 0],
    ],
    mean: [
      [6.25, null],
      [null, 4],
      [null, 0],
    ],
    count: [
      [2, 0],
      [1, 1],
      [null, 1],
    ],
    min: [
      [2.5, null],
      [null, 4],
      [null, 0],
    ],
    max: [
      [10, null],
      [null, 4],
      [null, 0],
    ],
  };
  for (const [aggregate, values] of Object.entries(expected)) {
    const table = sales();
    const before = JSON.stringify(table);
    const summary = runPipelineTables(
      table,
      recipe(aggregate as "sum" | "mean" | "count" | "min" | "max"),
    ).get("Summary")!;
    assert.deepEqual(summary.data.rows, [
      ["city", "2024", "2025"],
      ["Paris", ...values[0]!],
      ["Lyon", ...values[1]!],
      ["Nice", ...values[2]!],
    ]);
    assert.deepEqual(summary.columns, ["g:0", 'p:[1,"2024"]', 'p:[1,"2025"]']);
    assert.equal(JSON.stringify(table), before);
  }
});

test("retains typed category identities across changing input order", () => {
  const input = createTable("data", [
    ["group", "category", "value"],
    ["a", 1, 10],
    ["a", "1", 20],
    ["a", null, 3],
    ["a", "", 4],
  ]);
  const pipeline = recipe("sum");
  const first = runPipelineTables(input, pipeline).get("Summary")!;
  assert.deepEqual(first.data.rows[0], [
    "group",
    "1",
    "1 (2)",
    "(null)",
    "(empty)",
  ]);
  assert.deepEqual(first.columns, [
    "g:0",
    "p:[1,1]",
    'p:[1,"1"]',
    "p:[1,null]",
    'p:[1,""]',
  ]);
  const next = structuredClone(pipeline);
  next.steps.push({
    type: "filter",
    enabled: true,
    source: "Summary",
    output: { mode: "replace" },
    column: 'p:[1,"1"]',
    operator: "eq",
    value: 20,
  });
  input.rows = [
    input.rows[0]!,
    input.rows[2]!,
    input.rows[1]!,
    input.rows[3]!,
    input.rows[4]!,
  ];
  const result = runPipelineTables(input, next).get("Summary")!;
  assert.deepEqual([...result.rows!], [1]);
  input.rows = input.rows.filter((row) => row[1] !== "1");
  assert.throws(
    () => runPipelineTables(input, next),
    /source column.*does not exist/,
  );
});

test("pivot output participates in subsequent views, sorting, filtering and export", () => {
  const view = new SheetView(sales(), { columnNames: true, rowLabels: false });
  const pipeline = recipe("sum");
  pipeline.steps.push({
    type: "filter",
    enabled: true,
    source: "Summary",
    output: { mode: "replace" },
    column: 'p:[1,"2025"]',
    operator: "ge",
    value: 0,
  });
  view.setPipeline(pipeline);
  assert.equal(view.rowCount, 6);
  view.setTable("Summary");
  assert.equal(view.isPivoted(), true);
  assert.deepEqual(
    view.titles().map((title) => title.name),
    ["city", "2024", "2025"],
  );
  assert.equal(view.rowCount, 2);
  view.sort([{ column: 2, descending: true }]);
  const selection = {
    rows: [[0, 1] as [number, number]],
    columns: [[0, 2] as [number, number]],
  };
  assert.deepEqual(view.valuesWithHeaders(selection), [
    ["city", "2024", "2025"],
    ["Lyon", null, 4],
    ["Nice", null, 0],
  ]);
  view.setTable(SOURCE_TABLE);
  assert.equal(view.isPivoted(), false);
  assert.equal(view.rowCount, 6);
});

test("supports a global pivot and an empty input, and rejects invalid pivots", () => {
  const pipeline = recipe("sum");
  const step = pipeline.steps[0]!;
  if (step.type !== "pivot") throw new Error("Expected pivot");
  step.groupBy = [];
  const result = runPipelineTables(sales(), pipeline).get("Summary")!;
  assert.deepEqual(result.data.rows, [
    ["2024", "2025"],
    [12.5, 4],
  ]);
  const empty = runPipelineTables(
    createTable("data", [["g", "c", "v"]]),
    pipeline,
  ).get("Summary")!;
  assert.deepEqual(empty.data.rows, [[]]);
  assert.throws(
    () =>
      parsePipeline({
        ...pipeline,
        steps: [{ ...step, aggregate: "median" }],
      }),
    /Unknown pivot aggregation/,
  );
  assert.throws(
    () =>
      parsePipeline({
        ...pipeline,
        version: 2,
      }),
    /Pivot steps require/,
  );
  assert.throws(
    () =>
      runPipelineTables(
        createTable("data", [
          ["g", "c", "v"],
          ["x", "y", 1e308],
          ["x", "y", 1e308],
        ]),
        pipeline,
      ),
    /overflowed/,
  );
});

test("groups by multiple columns before pivoting", () => {
  const table = createTable("data", [
    ["city", "year", "kind", "value"],
    ["Paris", 2024, "A", 2],
    ["Paris", 2024, "B", 3],
    ["Paris", 2025, "A", 4],
    ["Lyon", 2024, "A", 5],
  ]);
  const pipeline = recipe("sum");
  const step = pipeline.steps[0]!;
  if (step.type !== "pivot") throw new Error("Expected pivot");
  step.groupBy = [0, 1];
  step.pivotColumn = 2;
  step.valueColumn = 3;
  const result = runPipelineTables(table, pipeline).get("Summary")!;
  assert.deepEqual(result.data.rows, [
    ["city", "year", "A", "B"],
    ["Paris", 2024, 2, 3],
    ["Paris", 2025, 4, null],
    ["Lyon", 2024, 5, null],
  ]);
});

test("can pivot a previous pivot without changing its table", () => {
  const pipeline = recipe("sum");
  pipeline.steps.push({
    type: "pivot",
    enabled: true,
    source: "Summary",
    output: { mode: "create", name: "By city" },
    groupBy: [],
    pivotColumn: "g:0",
    valueColumn: 'p:[1,"2024"]',
    aggregate: "sum",
  });
  const tables = runPipelineTables(sales(), pipeline);
  assert.deepEqual(tables.get("Summary")!.data.rows[0], [
    "city",
    "2024",
    "2025",
  ]);
  const result = tables.get("By city")!;
  assert.deepEqual(result.data.rows, [
    ["Paris", "Lyon", "Nice"],
    [12.5, null, null],
  ]);
  assert.deepEqual(result.columns, [
    'p:["g:0","Paris"]',
    'p:["g:0","Lyon"]',
    'p:["g:0","Nice"]',
  ]);
});
