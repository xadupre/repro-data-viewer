import { CellValue, numberPattern } from "./workbook";

export interface HistogramBin {
  start: number;
  end: number;
  count: number;
}

export interface ColumnHistogram {
  name: string;
  count: number;
  missing: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  std: number | null;
  bins: HistogramBin[];
}

export interface CorrelationMatrix {
  names: string[];
  /** Pearson coefficients, null when undefined (constant column or < 2 pairs). */
  values: (number | null)[][];
  /** Number of rows where both columns are numeric. */
  counts: number[][];
}

const maxBins = 50;
const maxCorrelationColumns = 100;

/** Converts a cell to a number, accepting numeric text such as "1,5" or "12%". */
export function toNumber(value: CellValue): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !numberPattern.test(value)) return null;
  let text = value.trim();
  const percent = text.endsWith("%");
  if (percent) text = text.slice(0, -1).trim();
  const number = Number(text.replace(",", "."));
  if (!Number.isFinite(number)) return null;
  return percent ? number / 100 : number;
}

function columnValues(rows: CellValue[][], column: number): (number | null)[] {
  return rows.map((row) => toNumber(row[column] ?? null));
}

export function computeHistograms(
  rows: CellValue[][],
  names: string[],
): ColumnHistogram[] {
  return names.map((name, column) => {
    const values = columnValues(rows, column).filter(
      (value): value is number => value !== null,
    );
    const count = values.length;
    const empty: ColumnHistogram = {
      name,
      count,
      missing: rows.length - count,
      min: null,
      max: null,
      mean: null,
      std: null,
      bins: [],
    };
    if (count === 0) return empty;

    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (const value of values) {
      if (value < min) min = value;
      if (value > max) max = value;
      sum += value;
    }
    const mean = sum / count;
    let squares = 0;
    for (const value of values) squares += (value - mean) ** 2;
    const std = count > 1 ? Math.sqrt(squares / (count - 1)) : 0;

    // Sturges' rule; a constant column gets a single bin.
    const binCount =
      min === max
        ? 1
        : Math.min(maxBins, Math.max(1, Math.ceil(Math.log2(count)) + 1));
    const width = (max - min) / binCount;
    const bins = Array.from({ length: binCount }, (_, index) => ({
      start: min + index * width,
      end: index === binCount - 1 ? max : min + (index + 1) * width,
      count: 0,
    }));
    for (const value of values) {
      const index =
        width === 0
          ? 0
          : Math.min(binCount - 1, Math.floor((value - min) / width));
      const bin = bins[index];
      if (bin) bin.count += 1;
    }
    return { ...empty, min, max, mean, std, bins };
  });
}

export function computeCorrelation(
  rows: CellValue[][],
  names: string[],
): CorrelationMatrix {
  if (names.length > maxCorrelationColumns)
    throw new Error(
      `Select at most ${maxCorrelationColumns} columns to compute correlations.`,
    );
  const columns = names.map((_, column) => columnValues(rows, column));
  const values: (number | null)[][] = [];
  const counts: number[][] = [];
  for (let i = 0; i < columns.length; i++) {
    values.push([]);
    counts.push([]);
    for (let j = 0; j < columns.length; j++) {
      if (j < i) {
        values[i]![j] = values[j]![i]!;
        counts[i]![j] = counts[j]![i]!;
        continue;
      }
      const [r, n] = pearson(columns[i]!, columns[j]!);
      values[i]![j] = r;
      counts[i]![j] = n;
    }
  }
  return { names, values, counts };
}

/** Pearson correlation over the rows where both values are numeric. */
function pearson(
  x: (number | null)[],
  y: (number | null)[],
): [number | null, number] {
  let n = 0;
  let sumX = 0;
  let sumY = 0;
  for (let index = 0; index < x.length; index++) {
    const a = x[index];
    const b = y[index];
    if (a === null || a === undefined || b === null || b === undefined)
      continue;
    n += 1;
    sumX += a;
    sumY += b;
  }
  if (n < 2) return [null, n];
  const meanX = sumX / n;
  const meanY = sumY / n;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < x.length; index++) {
    const a = x[index];
    const b = y[index];
    if (a === null || a === undefined || b === null || b === undefined)
      continue;
    covariance += (a - meanX) * (b - meanY);
    varianceX += (a - meanX) ** 2;
    varianceY += (b - meanY) ** 2;
  }
  if (varianceX === 0 || varianceY === 0) return [null, n];
  const r = covariance / Math.sqrt(varianceX * varianceY);
  return [Math.max(-1, Math.min(1, r)), n];
}
