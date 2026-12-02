import assert from "node:assert/strict";
import test from "node:test";
import { computeHistograms } from "../src/analysis";
import { SheetView, naturalKey } from "../src/view";
import { createTable } from "../src/workbook";

const cities = () =>
  createTable("Cities", [
    ["city", "country", "people", "area"],
    ["Paris", "FR", 2100, "105"],
    ["Lyon", "FR", 520, null],
    ["Berlin", "DE", 3700, "891"],
    ["Munich", "DE", 1500, "310"],
    ["Nice", "FR", null, "71"],
  ]);

test("exposes display coordinates without the name row and column", () => {
  const view = new SheetView(cities(), { columnNames: true, rowLabels: true });

  assert.equal(view.rowCount, 5);
  assert.equal(view.columnCount, 3);
  assert.equal(view.corner(), "city");
  assert.deepEqual(view.titles(), [
    { name: "country", letter: "B" },
    { name: "people", letter: "C" },
    { name: "area", letter: "D" },
  ]);
  assert.deepEqual(view.block(1, 2, 1, 5), {
    startRow: 1,
    startColumn: 1,
    columnCount: 2,
    rows: [
      [520, null],
      [3700, "891"],
    ],
    labels: ["Lyon", "Berlin"],
    sheetRows: [2, 3],
  });
});

test("sorts by several columns, numbers before text, blanks last", () => {
  const view = new SheetView(cities(), { columnNames: true, rowLabels: false });
  const city = () =>
    view.values({ rows: [[0, 4]], columns: [[0, 0]] }).map((row) => row[0]);

  view.sort([
    { column: 1, descending: false },
    { column: 2, descending: true },
  ]);
  assert.deepEqual(city(), ["Berlin", "Munich", "Paris", "Lyon", "Nice"]);
  assert.deepEqual(view.displaySort(), [
    { column: 1, descending: false },
    { column: 2, descending: true },
  ]);

  view.sort([{ column: 3, descending: true }]);
  assert.deepEqual(city(), ["Berlin", "Munich", "Paris", "Nice", "Lyon"]);

  // Blank cells stay last in both directions.
  const people = () =>
    view.values({ rows: [[0, 4]], columns: [[2, 2]] }).map((row) => row[0]);
  view.sort([{ column: 2, descending: false }]);
  assert.deepEqual(people(), [520, 1500, 2100, 3700, null]);
  view.sort([{ column: 2, descending: true }]);
  assert.deepEqual(people(), [3700, 2100, 1500, 520, null]);

  view.sort([]);
  assert.deepEqual(city(), ["Paris", "Lyon", "Berlin", "Munich", "Nice"]);
  assert.throws(() => view.sort([{ column: 9, descending: false }]), /Invalid/);
});

test("extracts non-adjacent rows and columns with their names", () => {
  const view = new SheetView(cities(), { columnNames: true, rowLabels: true });
  view.sort([{ column: 1, descending: false }]);
  const selection = {
    rows: [
      [0, 0],
      [3, 4],
    ] as [number, number][],
    columns: [
      [2, 2],
      [0, 0],
    ] as [number, number][],
  };

  // Sorted by people: Lyon, Munich, Paris, Berlin, then Nice (blank people).
  // Rows 0, 3, 4 are Lyon, Berlin, Nice; the leading null is Lyon's blank area.
  assert.deepEqual(
    view.values({ rows: [[0, 4]], columns: [[1, 1]] }).map((row) => row[0]),
    [520, 1500, 2100, 3700, null],
  );
  assert.deepEqual(view.values(selection), [
    [null, "FR"],
    ["891", "DE"],
    ["71", "FR"],
  ]);
  assert.deepEqual(view.valuesWithHeaders(selection), [
    ["city", "area", "country"],
    ["Lyon", null, "FR"],
    ["Berlin", "891", "DE"],
    ["Nice", "71", "FR"],
  ]);
  assert.deepEqual(view.columnNames(selection), ["area", "country"]);
  assert.throws(
    () => view.values({ rows: [[0, 5]], columns: [[0, 0]] }),
    /Invalid row/,
  );
});

test("orders text naturally and case-insensitively", () => {
  const words = ["item 10", "Item 2", "item 1b", "apple", "item 02"];
  assert.deepEqual(
    [...words].sort((a, b) => (naturalKey(a) < naturalKey(b) ? -1 : 1)),
    ["apple", "item 1b", "Item 2", "item 02", "item 10"],
  );
});

test("uses filtered source coordinates for sorting, exports and statistics", () => {
  const table = cities();
  const view = new SheetView(table, { columnNames: true, rowLabels: true });
  view.setPipeline({
    version: 1,
    headers: { columnNames: true, rowLabels: true },
    steps: [
      { type: "filter", enabled: true, column: 1, operator: "eq", value: "FR" },
      { type: "columns", enabled: true, mode: "keep", columns: [3, 0, 2] },
    ],
  });
  assert.equal(view.rowCount, 3);
  assert.deepEqual(view.titles(), [
    { name: "area", letter: "D" },
    { name: "people", letter: "C" },
  ]);
  view.sort([{ column: 1, descending: false }]);
  assert.deepEqual(view.block(0, 3, 0, 2), {
    startRow: 0,
    startColumn: 0,
    columnCount: 2,
    rows: [
      [null, 520],
      ["105", 2100],
      ["71", null],
    ],
    labels: ["Lyon", "Paris", "Nice"],
    sheetRows: [2, 1, 5],
  });
  const selection = {
    rows: [[0, 2] as [number, number]],
    columns: [[0, 1] as [number, number]],
  };
  assert.deepEqual(view.valuesWithHeaders(selection), [
    ["city", "area", "people"],
    ["Lyon", null, 520],
    ["Paris", "105", 2100],
    ["Nice", "71", null],
  ]);
  assert.deepEqual(view.columnNames(selection), ["area", "people"]);
  assert.deepEqual(
    computeHistograms(view.values(selection), view.columnNames(selection)).map(
      ({ name, count, mean }) => ({ name, count, mean }),
    ),
    [
      { name: "area", count: 2, mean: 88 },
      { name: "people", count: 2, mean: 1310 },
    ],
  );
  view.sort([]);
  assert.equal(view.sheetRow(0), 1);
  assert.equal(table.rows.length, 6);

  const previous = view.processing();
  const version = view.version;
  assert.throws(
    () =>
      view.setPipeline({
        ...previous,
        steps: [
          ...previous.steps,
          {
            type: "filter",
            enabled: true,
            source: "$source",
            output: { mode: "replace" },
            column: 1,
            operator: "isEmpty",
          },
        ],
      }),
    /removed/,
  );
  assert.deepEqual(view.processing(), previous);
  assert.equal(view.version, version);
});

test("handles zero matches and projections that remove row labels or sorted columns", () => {
  const view = new SheetView(cities(), { columnNames: true, rowLabels: true });
  view.sort([{ column: 1, descending: true }]);
  view.setPipeline({
    version: 1,
    headers: { columnNames: true, rowLabels: true },
    steps: [{ type: "columns", enabled: true, mode: "keep", columns: [3, 1] }],
  });

  assert.equal(view.columnOffset, 0);
  assert.equal(view.corner(), null);
  assert.deepEqual(view.displaySort(), []);
  assert.deepEqual(view.block(0, 1, 0, 2).rows, [["105", "FR"]]);
  view.setPipeline({
    ...view.processing(),
    steps: [
      {
        type: "filter",
        enabled: true,
        source: "$source",
        output: { mode: "replace" },
        column: 2,
        operator: "gt",
        value: 10000,
      },
    ],
  });
  assert.equal(view.rowCount, 0);
  assert.deepEqual(view.block(0, 1, 0, 2).sheetRows, []);
  view.setPipeline({
    ...view.processing(),
    steps: [
      {
        type: "columns",
        enabled: true,
        source: "$source",
        output: { mode: "replace" },
        mode: "keep",
        columns: [],
      },
    ],
  });
  assert.equal(view.columnCount, 0);
  assert.equal(view.rowCount, 5);
});

test("switches between derived tables while preserving original cell coordinates", () => {
  const view = new SheetView(cities(), {
    columnNames: true,
    rowLabels: true,
  });
  view.setPipeline({
    version: 2,
    headers: { columnNames: true, rowLabels: true },
    steps: [
      {
        type: "filter",
        enabled: true,
        source: "$source",
        output: { mode: "create", name: "French cities" },
        column: 1,
        operator: "eq",
        value: "FR",
      },
      {
        type: "columns",
        enabled: true,
        source: "French cities",
        output: { mode: "replace" },
        mode: "keep",
        columns: [0, 2],
      },
      {
        type: "filter",
        enabled: true,
        source: "$source",
        output: { mode: "replace" },
        column: 1,
        operator: "eq",
        value: "DE",
      },
    ],
  });
  assert.deepEqual(view.tableNames(), ["$source", "French cities"]);
  assert.equal(view.rowCount, 2);
  assert.deepEqual(view.block(0, 2, 0, 1).labels, ["Berlin", "Munich"]);
  view.setTable("French cities");
  assert.equal(view.rowCount, 3);
  assert.equal(view.columnCount, 1);
  view.sort([{ column: 0, descending: false }]);
  const selection = {
    rows: [[0, 2] as [number, number]],
    columns: [[0, 0] as [number, number]],
  };
  assert.deepEqual(view.valuesWithHeaders(selection), [
    ["city", "people"],
    ["Lyon", 520],
    ["Paris", 2100],
    ["Nice", null],
  ]);
  assert.deepEqual(view.block(0, 3, 0, 1).sheetRows, [2, 1, 5]);
  assert.throws(() => view.setTable("missing"), /does not exist/);
  assert.equal(view.selectedTable(), "French cities");
  view.setTable("$source");
  assert.deepEqual(view.displaySort(), []);
  view.setTable("French cities");
  view.setPipeline({ ...view.processing(), steps: [] });
  assert.equal(view.selectedTable(), "$source");
  assert.equal(view.rowCount, 5);
});
