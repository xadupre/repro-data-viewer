import assert from "node:assert/strict";
import test from "node:test";
import {
  computeCorrelation,
  computeHistograms,
  toNumber,
} from "../src/analysis";

test("parses numeric cells and numeric text", () => {
  assert.equal(toNumber(2.5), 2.5);
  assert.equal(toNumber(" 1,5 "), 1.5);
  assert.equal(toNumber("12%"), 0.12);
  assert.equal(toNumber("1e3"), 1000);
  assert.equal(toNumber("abc"), null);
  assert.equal(toNumber(true), null);
  assert.equal(toNumber(null), null);
});

test("computes one histogram per column, ignoring non-numeric cells", () => {
  const [values, constant, text] = computeHistograms(
    [
      [1, 5, "a"],
      [2, 5, null],
      ["3", 5, "b"],
      [4, 5, "c"],
      [null, "x", "d"],
    ],
    ["values", "constant", "text"],
  );

  assert.equal(values?.count, 4);
  assert.equal(values?.missing, 1);
  assert.equal(values?.min, 1);
  assert.equal(values?.max, 4);
  assert.equal(values?.mean, 2.5);
  assert.equal(
    values?.bins.reduce((total, bin) => total + bin.count, 0),
    4,
  );
  assert.equal(values?.bins.length, 3);
  assert.equal(values?.bins.at(-1)?.end, 4);
  assert.deepEqual(constant?.bins, [{ start: 5, end: 5, count: 4 }]);
  assert.equal(constant?.std, 0);
  assert.deepEqual(text?.bins, []);
  assert.equal(text?.mean, null);
});

test("computes a symmetric Pearson matrix on pairwise complete rows", () => {
  const result = computeCorrelation(
    [
      [1, 2, 10, 7],
      [2, 4, 8, 7],
      [3, 6, 6, 7],
      [4, "x", 4, 7],
    ],
    ["a", "b", "c", "d"],
  );

  assert.deepEqual(result.names, ["a", "b", "c", "d"]);
  assert.equal(result.values[0]?.[0], 1);
  assert.equal(result.values[0]?.[1], 1);
  assert.equal(result.values[0]?.[2], -1);
  assert.equal(result.values[2]?.[0], -1);
  assert.equal(result.values[0]?.[3], null);
  assert.equal(result.counts[0]?.[1], 3);
  assert.equal(result.counts[0]?.[2], 4);
});
