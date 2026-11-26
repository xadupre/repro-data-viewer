import assert from "node:assert/strict";
import test from "node:test";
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
