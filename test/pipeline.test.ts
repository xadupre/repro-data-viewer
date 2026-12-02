import assert from "node:assert/strict";
import test from "node:test";
import {
  FilterOperator,
  FilterStep,
  ColumnsStep,
  Pipeline,
  SOURCE_TABLE,
  parsePipeline,
  runPipeline,
  runPipelineTables,
  tablePipeline,
} from "../src/pipeline";
import { PipelineStore } from "../src/pipeline-store";
import { createTable } from "../src/workbook";

type LegacyStep =
  | Omit<FilterStep, "source" | "output">
  | Omit<ColumnsStep, "source" | "output">;

const pipeline = (steps: LegacyStep[]): Pipeline => ({
  version: 3,
  headers: { columnNames: true, rowLabels: false },
  steps: steps.map((step) => ({
    ...step,
    source: SOURCE_TABLE,
    output: { mode: "replace" },
  })),
});

test("runs ordered filters and column projections on source indices", () => {
  const table = createTable("data", [
    ["name", "score", "active"],
    ["A", 2, true],
    ["B", "3,5", false],
    ["C", 4, true],
  ]);
  const recipe = pipeline([
    { type: "filter", enabled: true, column: 1, operator: "ge", value: 3 },
    { type: "columns", enabled: true, mode: "keep", columns: [2, 0] },
    { type: "filter", enabled: true, column: 2, operator: "eq", value: true },
    { type: "columns", enabled: true, mode: "exclude", columns: [2] },
  ]);
  const original = JSON.stringify(table);
  const result = runPipeline(
    table,
    parsePipeline(JSON.parse(JSON.stringify(recipe))),
  );
  assert.deepEqual([...result.rows!], [3]);
  assert.deepEqual(result.columns, [0]);
  assert.equal(JSON.stringify(table), original);

  recipe.steps.push({
    type: "filter",
    enabled: true,
    source: SOURCE_TABLE,
    output: { mode: "replace" },
    column: 1,
    operator: "isEmpty",
  });
  assert.throws(() => runPipeline(table, recipe), /Step 5.*removed/);
  recipe.steps[4]!.enabled = false;
  assert.deepEqual([...runPipeline(table, recipe).rows!], [3]);
  assert.throws(
    () =>
      runPipeline(
        table,
        pipeline([
          { type: "columns", enabled: true, mode: "keep", columns: [99] },
        ]),
      ),
    /does not exist/,
  );
});

test("a table has one result for its whole operation chain and retains its source", () => {
  const table = createTable("data", [
    ["name", "score"],
    ["A", 2],
    ["B", 3],
  ]);
  const recipe = parsePipeline({
    version: 4,
    headers: { columnNames: true, rowLabels: false },
    tables: [{ source: SOURCE_TABLE, name: "result" }],
    steps: [
      {
        type: "filter",
        source: "result",
        output: { mode: "replace" },
        enabled: false,
        expression: "score > 10",
      },
      {
        type: "filter",
        source: "result",
        output: { mode: "replace" },
        enabled: true,
        expression: "score > 2",
      },
      {
        type: "columns",
        source: "result",
        output: { mode: "replace" },
        enabled: true,
        expression: "name",
      },
    ],
  });
  const results = runPipelineTables(table, recipe);
  assert.deepEqual([...results.keys()], [SOURCE_TABLE, "result"]);
  assert.equal(results.get(SOURCE_TABLE)!.rows, null);
  assert.deepEqual(results.get(SOURCE_TABLE)!.columns, [0, 1]);
  assert.deepEqual([...results.get("result")!.rows!], [2]);
  assert.deepEqual(results.get("result")!.columns, [0]);
  recipe.steps = recipe.steps.map((step) => ({ ...step, enabled: false }));
  const unchanged = runPipelineTables(table, recipe);
  assert.deepEqual(unchanged.get("result"), unchanged.get(SOURCE_TABLE));
});

test("empty table chains can use earlier results without modifying those results", () => {
  const table = createTable("data", [["score"], [2], [3]]);
  const recipe = parsePipeline({
    version: 4,
    headers: { columnNames: true, rowLabels: false },
    tables: [
      { source: SOURCE_TABLE, name: "copy" },
      { source: "copy", name: "filtered" },
    ],
    steps: [
      {
        type: "filter",
        source: "filtered",
        output: { mode: "replace" },
        enabled: true,
        expression: "score > 2",
      },
    ],
  });
  const results = runPipelineTables(table, recipe);
  assert.equal(results.get("copy")!.rows, null);
  assert.deepEqual([...results.get("filtered")!.rows!], [2]);
  assert.throws(
    () =>
      parsePipeline({ ...recipe, tables: [{ source: "copy", name: "copy" }] }),
    /earlier result/,
  );
  assert.throws(
    () =>
      parsePipeline({
        ...recipe,
        steps: [{ ...recipe.steps[0], source: SOURCE_TABLE }],
      }),
    /never the original/,
  );
  assert.throws(
    () =>
      parsePipeline({
        ...recipe,
        tables: [{ source: SOURCE_TABLE, name: "" }],
      }),
    /non-empty/,
  );
});

test("groups each table's operations before evaluating dependent results", () => {
  const recipe = parsePipeline({
    version: 4,
    headers: { columnNames: true, rowLabels: false },
    tables: [
      { source: SOURCE_TABLE, name: "parent" },
      { source: "parent", name: "child" },
    ],
    steps: [
      {
        type: "columns",
        source: "child",
        output: { mode: "replace" },
        enabled: true,
        expression: "name",
      },
      {
        type: "filter",
        source: "parent",
        output: { mode: "replace" },
        enabled: true,
        expression: "score > 2",
      },
    ],
  });
  assert.deepEqual(
    recipe.steps.map((step) => step.source),
    ["parent", "child"],
  );
  const result = runPipelineTables(
    createTable("data", [
      ["name", "score"],
      ["A", 1],
      ["B", 3],
    ]),
    recipe,
  );
  assert.deepEqual([...result.get("child")!.rows!], [2]);
  assert.deepEqual(result.get("child")!.columns, [0]);
});

test("migrates legacy branches while keeping their source snapshots and the original", () => {
  const table = createTable("data", [["score"], [1], [2], [3]]);
  const legacy = parsePipeline({
    version: 3,
    headers: { columnNames: true, rowLabels: false },
    steps: [
      {
        type: "filter",
        source: SOURCE_TABLE,
        output: { mode: "replace" },
        enabled: true,
        expression: "score >= 2",
      },
      {
        type: "columns",
        source: SOURCE_TABLE,
        output: { mode: "create", name: "snapshot" },
        enabled: true,
        expression: "*",
      },
      {
        type: "filter",
        source: SOURCE_TABLE,
        output: { mode: "replace" },
        enabled: true,
        expression: "score >= 3",
      },
    ],
  });
  const migrated = parsePipeline(tablePipeline(legacy));
  const results = runPipelineTables(table, migrated);
  assert.equal(results.get(SOURCE_TABLE)!.rows, null);
  assert.deepEqual([...results.get("snapshot")!.rows!], [2, 3]);
  assert.deepEqual([...results.get("Result")!.rows!], [3]);
  assert.equal(JSON.stringify(table.rows), '[["score"],[1],[2],[3]]');
});

test("migrating a disabled duplicate creation keeps the existing result data", () => {
  const legacy = parsePipeline({
    version: 3,
    headers: { columnNames: true, rowLabels: false },
    steps: [
      {
        type: "filter",
        source: SOURCE_TABLE,
        output: { mode: "create", name: "result" },
        enabled: true,
        expression: "score > 1",
      },
      {
        type: "filter",
        source: SOURCE_TABLE,
        output: { mode: "create", name: "result" },
        enabled: false,
        expression: "score < 1",
      },
      {
        type: "filter",
        source: "result",
        output: { mode: "replace" },
        enabled: true,
        expression: "score < 3",
      },
    ],
  });
  const results = runPipelineTables(
    createTable("data", [["score"], [1], [2], [3]]),
    tablePipeline(legacy),
  );
  assert.deepEqual([...results.get("result")!.rows!], [2]);
});

test("branches from named tables without changing other tables", () => {
  const table = createTable("data", [
    ["name", "score", "active"],
    ["A", 2, true],
    ["B", 3, false],
    ["C", 4, true],
  ]);
  const recipe = parsePipeline({
    version: 2,
    headers: { columnNames: true, rowLabels: false },
    steps: [
      {
        type: "filter",
        enabled: true,
        source: SOURCE_TABLE,
        output: { mode: "create", name: "high" },
        column: 1,
        operator: "ge",
        value: 3,
      },
      {
        type: "filter",
        enabled: true,
        source: SOURCE_TABLE,
        output: { mode: "create", name: "low" },
        column: 1,
        operator: "lt",
        value: 3,
      },
      {
        type: "filter",
        enabled: true,
        source: SOURCE_TABLE,
        output: { mode: "replace" },
        column: 2,
        operator: "eq",
        value: false,
      },
      {
        type: "columns",
        enabled: true,
        source: "high",
        output: { mode: "replace" },
        mode: "keep",
        columns: [2, 0],
      },
      {
        type: "filter",
        enabled: true,
        source: "high",
        output: { mode: "create", name: "active" },
        column: 2,
        operator: "eq",
        value: true,
      },
    ],
  });
  const tables = runPipelineTables(table, recipe);
  assert.deepEqual([...tables.keys()], [SOURCE_TABLE, "high", "low", "active"]);
  assert.deepEqual([...tables.get(SOURCE_TABLE)!.rows!], [2]);
  assert.deepEqual([...tables.get("high")!.rows!], [2, 3]);
  assert.deepEqual(tables.get("high")!.columns, [2, 0]);
  assert.deepEqual([...tables.get("low")!.rows!], [1]);
  assert.deepEqual(tables.get("low")!.columns, [0, 1, 2]);
  assert.deepEqual([...tables.get("active")!.rows!], [3]);
  assert.deepEqual(tables.get("active")!.columns, [2, 0]);

  const invalid = structuredClone(recipe);
  invalid.steps[0]!.enabled = false;
  assert.throws(
    () => runPipelineTables(table, invalid),
    /source table "high" does not exist/,
  );
  const duplicate = structuredClone(recipe);
  duplicate.steps[1]!.output = { mode: "create", name: "high" };
  assert.throws(() => runPipelineTables(table, duplicate), /already exists/);
  const missingColumn = structuredClone(recipe);
  const last = missingColumn.steps[4]!;
  if (last.type !== "filter" || "expression" in last)
    throw new Error("Expected predicate filter");
  last.column = 1;
  assert.throws(() => runPipelineTables(table, missingColumn), /removed/);
});

test("migrates version 1 pipelines to the base table", () => {
  const migrated = parsePipeline({
    version: 1,
    headers: { columnNames: true, rowLabels: false },
    steps: [
      { type: "filter", enabled: true, column: 0, operator: "eq", value: "A" },
    ],
  });
  assert.equal(migrated.version, 3);
  assert.deepEqual(migrated.steps[0]!.source, SOURCE_TABLE);
  assert.deepEqual(migrated.steps[0]!.output, { mode: "replace" });
  const result = runPipeline(
    createTable("data", [["name"], ["A"], ["B"]]),
    migrated,
  );
  assert.deepEqual([...result.rows!], [1]);
  assert.throws(
    () =>
      parsePipeline({
        ...migrated,
        steps: [{ ...migrated.steps[0], source: "" }],
      }),
    /source table/,
  );
  assert.throws(
    () =>
      parsePipeline({
        ...migrated,
        steps: [
          {
            ...migrated.steps[0],
            output: { mode: "create", name: SOURCE_TABLE },
          },
        ],
      }),
    /table needs/,
  );
});

test("defines typed comparisons, empty cells and case-sensitive text filters", () => {
  const table = createTable("values", [
    ["value"],
    [null],
    [""],
    [2],
    ["2"],
    ["12%"],
    [true],
    ["Abc"],
    ["abc"],
  ]);
  const rows = (
    operator: FilterOperator,
    value?: string | number | boolean,
  ) => {
    const step: Omit<FilterStep, "source" | "output"> = {
      type: "filter",
      enabled: true,
      column: 0,
      operator,
    };
    if (value !== undefined) step.value = value;
    return [...runPipeline(table, parsePipeline(pipeline([step]))).rows!];
  };
  assert.deepEqual(rows("isEmpty"), [1, 2]);
  assert.deepEqual(rows("isNotEmpty"), [3, 4, 5, 6, 7, 8]);
  assert.deepEqual(rows("eq", 2), [3, 4]);
  assert.deepEqual(rows("ne", 2), [5]);
  assert.deepEqual(rows("eq", "2"), [4]);
  assert.deepEqual(rows("eq", true), [6]);
  assert.deepEqual(rows("gt", 0.12), [3, 4]);
  assert.deepEqual(rows("le", 0.12), [5]);
  assert.deepEqual(rows("contains", "bc"), [7, 8]);
  assert.deepEqual(rows("startsWith", "A"), [7]);
  assert.deepEqual(rows("endsWith", "c"), [7, 8]);
  assert.deepEqual(rows("lt", 2), [5]);
  assert.deepEqual(rows("ge", 2), [3, 4]);
});

test("rejects malformed or unsupported pipeline documents explicitly", () => {
  const valid = pipeline([]);
  for (const input of [
    null,
    { ...valid, version: 4 },
    { ...valid, unexpected: true },
    { ...valid, headers: { columnNames: "yes", rowLabels: false } },
    { ...valid, steps: {} },
    pipeline([
      { type: "columns", enabled: true, mode: "keep", columns: [0, 0] },
    ]),
    pipeline([
      {
        type: "filter",
        enabled: true,
        column: 0,
        operator: "gt",
        value: "bad",
      },
    ]),
    pipeline([
      { type: "filter", enabled: true, column: 0, operator: "eq", value: NaN },
    ]),
    pipeline([
      { type: "filter", enabled: true, column: -1, operator: "isEmpty" },
    ]),
    pipeline([
      {
        type: "filter",
        enabled: true,
        column: 0,
        operator: "isEmpty",
        value: "unused",
      },
    ]),
  ])
    assert.throws(() => parsePipeline(input));
});

test("persists separate pipelines per file and sheet and propagates save errors", async () => {
  const values = new Map<string, unknown>();
  const state = {
    get(key: string) {
      return values.get(key);
    },
    async update(key: string, value: unknown) {
      values.set(key, structuredClone(value));
    },
  };
  const store = new PipelineStore(state);
  const recipe = pipeline([
    { type: "columns", enabled: true, mode: "keep", columns: [1] },
  ]);
  await store.save("file:///data.csv", "sheet", recipe);
  const reopened = new PipelineStore(state);
  assert.deepEqual(reopened.load("file:///data.csv", "sheet"), recipe);
  assert.equal(reopened.load("file:///other.csv", "sheet"), undefined);
  assert.equal(reopened.load("file:///data.csv", "other"), undefined);
  const loaded = reopened.load("file:///data.csv", "sheet")!;
  loaded.steps.length = 0;
  assert.deepEqual(store.load("file:///data.csv", "sheet"), recipe);
  const failing = new PipelineStore({
    get: state.get,
    async update() {
      throw new Error("storage full");
    },
  });
  await assert.rejects(
    () => failing.save("file:///data.csv", "sheet", recipe),
    /storage full/,
  );
});
