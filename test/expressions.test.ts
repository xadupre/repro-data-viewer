import assert from "node:assert/strict";
import test from "node:test";
import {
  compileFilter,
  compileSelection,
  evaluateCondition,
} from "../src/expressions";
import {
  PipelineColumn,
  SOURCE_TABLE,
  parsePipeline,
  runPipeline,
} from "../src/pipeline";
import { SheetView } from "../src/view";
import { CellValue, createTable } from "../src/workbook";

const schema: PipelineColumn[] = [
  { source: 0, letter: "A", name: "Product" },
  { source: 1, letter: "B", name: "Units" },
  { source: 2, letter: "C", name: "Active" },
];

const evaluate = (text: string, row: CellValue[]) =>
  evaluateCondition(compileFilter(text, schema).condition, (ref) => {
    assert.equal(typeof ref, "number");
    return row[Number(ref)] ?? null;
  });

test("filter expressions respect boolean precedence, grouping and typed comparisons", () => {
  const expression = 'Product = "Pen" OR Units >= 10 AND Active = true';
  assert.equal(evaluate(expression, ["Pen", 0, false]), true);
  assert.equal(evaluate(expression, ["Book", "12,5", true]), true);
  assert.equal(evaluate(expression, ["Book", 12, false]), false);
  assert.equal(
    evaluate('(Product = "Pen" OR Units >= 10) AND NOT Active = false', [
      "Pen",
      0,
      false,
    ]),
    false,
  );
  assert.equal(
    evaluate('!(Units < 10) && Product != "Pen"', ["Book", 12, true]),
    true,
  );
  assert.equal(evaluate("Units >= 1", ["Book", true, true]), false);
  assert.equal(evaluate("Units != 1", ["Book", null, true]), false);
  assert.equal(
    evaluate("Units IS EMPTY OR Product IS NOT NULL", [null, "", true]),
    true,
  );
  assert.equal(
    evaluate(
      'Product CONTAINS "e" AND Product STARTSWITH "P" AND Product ENDSWITH "n"',
      ["Pen"],
    ),
    true,
  );
  assert.equal(evaluate('Product CONTAINS "p"', ["Pen"]), false);
});

test("quoted columns and literals preserve punctuation, quotes and Unicode", () => {
  const columns = [
    { source: 0, letter: "A", name: "co`l\\onne" },
    { source: 1, letter: "B", name: "quantité" },
  ];
  const { condition } = compileFilter(
    "`co``l\\onne` = 'O''Brien\\n' AND quantité >= -1.5e2",
    columns,
  );
  const values: CellValue[] = ["O'Brien\n", -100];
  assert.equal(
    evaluateCondition(condition, (ref) => values[Number(ref)]!),
    true,
  );
  assert.throws(
    () => compileFilter("Product = 'unfinished", schema),
    /Unterminated/,
  );
  assert.throws(
    () => compileFilter('Product = "\\x"', schema),
    /Invalid string escape/,
  );
});

test("column selections retain order and support exclusion, all and none", () => {
  assert.deepEqual(
    compileSelection("Units, `Product`", schema).columns,
    [1, 0],
  );
  const excluded = compileSelection("* EXCEPT Active, Units", schema);
  assert.equal(excluded.mode, "exclude");
  assert.deepEqual(excluded.columns, [2, 1]);
  assert.deepEqual(compileSelection("*", schema).columns, [0, 1, 2]);
  assert.deepEqual(compileSelection("NONE", schema).columns, []);
  for (const expression of [
    "",
    "Product,",
    "Product, Product",
    "* EXCEPT",
    "Missing",
  ])
    assert.throws(() => compileSelection(expression, schema));
});

test("ambiguous columns require explicit stable references and bindings survive schema changes", () => {
  const first: PipelineColumn[] = [
    { source: "p:[1,1]", letter: "A", name: "1" },
    { source: 'p:[1,"1"]', letter: "B", name: "1 (2)" },
  ];
  const compiled = compileFilter("`1 (2)` = 5", first);
  const reordered = first
    .map((column, index) => ({ ...column, name: index ? "1" : "1 (2)" }))
    .reverse();
  const next = compileFilter("`1 (2)` = 5", reordered, compiled.bindings);
  assert.deepEqual(next.condition, compiled.condition);
  assert.throws(
    () => compileFilter("`1 (2)` = 5", [first[0]!], compiled.bindings),
    /no longer available/,
  );
  assert.deepEqual(
    compileFilter("`1` = 5", first, compiled.bindings).bindings,
    [{ name: "1", column: "p:[1,1]" }],
  );
  const duplicates = schema.map((column) => ({ ...column, name: "duplicate" }));
  assert.throws(() => compileFilter("duplicate = 5", duplicates), /Ambiguous/);
  assert.equal(
    compileFilter("col(1) = 5", duplicates).condition.type,
    "comparison",
  );
  assert.deepEqual(compileSelection('col("p:[1,\\"1\\"]")', first).columns, [
    'p:[1,"1"]',
  ]);
  assert.throws(() => compileSelection("col(99)", schema), /unavailable/);
});

test("expressions reject invalid syntax, incompatible values and JavaScript", () => {
  for (const expression of [
    "",
    "Units >",
    "Units > '10'",
    "Units contains 10",
    "Product = null",
    "Product = 1e999",
    "Product = 1 trailing",
    "Missing = 1",
    "Units > 0 OR Missing = 1",
    'Product = "Pen"; process.exit()',
    "process.exit()",
    "Product constructor 1",
    "Units > 0 || globalThis",
    "Units + 1 > 0",
    "Product IS NOT",
  ])
    assert.throws(() => compileFilter(expression, schema), expression);
  assert.throws(
    () =>
      compileFilter(`${"(".repeat(130)}Units = 1${")".repeat(130)}`, schema),
    /nesting/,
  );
});

test("text steps are bound, persisted and evaluated atomically with projections", () => {
  const view = new SheetView(
    createTable("data", [
      ["Product", "Units", "Active"],
      ["Pen", 30, true],
      ["Book", 12, false],
      ["Empty", null, true],
    ]),
  );
  const input = {
    version: 3,
    headers: { columnNames: true, rowLabels: true },
    steps: [
      {
        type: "filter",
        enabled: true,
        source: SOURCE_TABLE,
        output: { mode: "create", name: "chosen" },
        expression: "Units >= 10 AND Active = true",
      },
      {
        type: "columns",
        enabled: true,
        source: "chosen",
        output: { mode: "replace" },
        expression: "Active, Product",
      },
    ],
  };
  view.setPipeline(input);
  view.setTable("chosen");
  assert.deepEqual(view.columnReferences(), [2]);
  assert.deepEqual(view.block(0, 9, 0, 9).rows, [[true]]);
  const saved = view.processing();
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);
  assert.equal("bindings" in saved.steps[0]!, true);
  assert.deepEqual(runPipeline(view.table, saved, "chosen").columns, [2, 0]);
  const invalid = structuredClone(input);
  invalid.steps[0]!.expression = "Units >";
  assert.throws(() => view.setPipeline(invalid), /Step 1/);
  assert.deepEqual(view.processing(), saved);
  assert.deepEqual(view.columnReferences(), [2]);
  assert.throws(
    () =>
      runPipeline(
        createTable("empty", [["Product", "Units", "Active"]]),
        parsePipeline(invalid),
      ),
    /Step 1/,
  );
});

test("text pipelines validate bindings, disabled drafts and removed columns", () => {
  const step = {
    type: "filter",
    enabled: true,
    source: SOURCE_TABLE,
    output: { mode: "replace" },
    expression: "Units > 0",
  };
  const input = (steps: unknown[]) => ({
    version: 3,
    headers: { columnNames: true, rowLabels: false },
    steps,
  });
  const data = createTable("data", [
    ["Product", "Units", "Active"],
    ["Pen", 30, true],
  ]);
  assert.throws(
    () =>
      parsePipeline(
        input([
          {
            ...step,
            bindings: [
              { name: "Units", column: 1 },
              { name: "Units", column: 2 },
            ],
          },
        ]),
      ),
    /unique/,
  );
  assert.throws(
    () => parsePipeline(input([{ ...step, column: 1 }])),
    /Unknown property/,
  );
  assert.throws(
    () =>
      parsePipeline(
        input([{ ...step, bindings: [{ name: "Units", column: -1 }] }]),
      ),
    /Invalid column/,
  );
  assert.equal(
    runPipeline(
      data,
      parsePipeline(input([{ ...step, enabled: false, expression: "" }])),
    ).rows,
    null,
  );
  assert.throws(
    () =>
      runPipeline(
        data,
        parsePipeline(
          input([
            { ...step, type: "columns", expression: "* EXCEPT Units" },
            { ...step, bindings: [{ name: "Units", column: 1 }] },
          ]),
        ),
      ),
    /Step 2.*no longer available/,
  );
});
