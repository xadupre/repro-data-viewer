import { toNumber } from "./analysis";
import {
  ColumnBinding,
  Condition,
  compileFilter,
  compileSelection,
  evaluateCondition,
} from "./expressions";
import { CellValue, Table, cell, columnLetter, createTable } from "./workbook";

export type FilterOperator =
  | "eq"
  | "ne"
  | "gt"
  | "ge"
  | "lt"
  | "le"
  | "contains"
  | "startsWith"
  | "endsWith"
  | "isEmpty"
  | "isNotEmpty";

export const SOURCE_TABLE = "$source";

export type StepOutput = { mode: "replace" } | { mode: "create"; name: string };
export type ColumnRef = number | string;

export interface FilterStep {
  type: "filter";
  enabled: boolean;
  source: string;
  output: StepOutput;
  /** Stable column reference, independent of projection and display order. */
  column: ColumnRef;
  operator: FilterOperator;
  value?: string | number | boolean;
}

export interface ColumnsStep {
  type: "columns";
  enabled: boolean;
  source: string;
  output: StepOutput;
  mode: "keep" | "exclude";
  columns: ColumnRef[];
}

export interface PivotStep {
  type: "pivot";
  enabled: boolean;
  source: string;
  output: StepOutput;
  groupBy: ColumnRef[];
  pivotColumn: ColumnRef;
  valueColumn: ColumnRef;
  aggregate: "sum" | "mean" | "count" | "min" | "max";
}

export interface ExpressionStep {
  type: "filter" | "columns";
  enabled: boolean;
  source: string;
  output: StepOutput;
  expression: string;
  bindings?: ColumnBinding[];
}

export type PipelineStep =
  FilterStep | ColumnsStep | PivotStep | ExpressionStep;

interface LegacyPipeline {
  version: 3;
  headers: { columnNames: boolean; rowLabels: boolean };
  steps: PipelineStep[];
}

export interface TableTarget {
  source: string;
  name: string;
  /** `name = <sql>; ...` script whose last statement gives the table. */
  sql?: string;
}

export interface TablePipeline {
  version: 4;
  headers: { columnNames: boolean; rowLabels: boolean };
  tables: TableTarget[];
  steps: PipelineStep[];
}

export type Pipeline = LegacyPipeline | TablePipeline;

const operators = new Set<string>([
  "eq",
  "ne",
  "gt",
  "ge",
  "lt",
  "le",
  "contains",
  "startsWith",
  "endsWith",
  "isEmpty",
  "isNotEmpty",
]);

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a JSON object.");
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: string[]): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw new Error(`Unknown property "${key}".`);
}

function column(value: unknown, version: number): ColumnRef {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return value;
  if (version >= 3 && typeof value === "string" && /^(g:|p:)/.test(value))
    return value;
  throw new Error("Invalid column reference.");
}

function columns(value: unknown, version: number): ColumnRef[] {
  if (!Array.isArray(value)) throw new Error("Columns must be an array.");
  const result = value.map((item) => column(item, version));
  if (new Set(result).size !== result.length)
    throw new Error("Column references must be unique.");
  return result;
}

export function parsePipeline(input: unknown): Pipeline {
  const data = record(input);
  exactKeys(data, [
    "version",
    "headers",
    "steps",
    ...(data.version === 4 ? ["tables"] : []),
  ]);
  if (
    data.version !== 1 &&
    data.version !== 2 &&
    data.version !== 3 &&
    data.version !== 4
  )
    throw new Error("Unsupported pipeline version.");
  const version = data.version;
  const headers = record(data.headers);
  exactKeys(headers, ["columnNames", "rowLabels"]);
  if (
    typeof headers.columnNames !== "boolean" ||
    typeof headers.rowLabels !== "boolean"
  )
    throw new Error("Pipeline header options must be booleans.");
  if (!Array.isArray(data.steps))
    throw new Error("Pipeline steps must be an array.");
  const steps = data.steps.map((raw, index): PipelineStep => {
    try {
      const step = record(raw);
      if (typeof step.enabled !== "boolean")
        throw new Error("enabled must be a boolean.");
      let source = SOURCE_TABLE;
      let output: StepOutput = { mode: "replace" };
      if (version !== 1) {
        if (typeof step.source !== "string" || step.source.trim() === "")
          throw new Error("A source table is required.");
        source = step.source;
        const rawOutput = record(step.output);
        if (rawOutput.mode === "replace") {
          exactKeys(rawOutput, ["mode"]);
        } else if (rawOutput.mode === "create") {
          exactKeys(rawOutput, ["mode", "name"]);
          if (
            typeof rawOutput.name !== "string" ||
            rawOutput.name.trim() === "" ||
            rawOutput.name !== rawOutput.name.trim() ||
            rawOutput.name === SOURCE_TABLE
          )
            throw new Error("The new table needs a non-empty, unique name.");
          output = { mode: "create", name: rawOutput.name };
        } else {
          throw new Error('Output mode must be "replace" or "create".');
        }
      }
      const common = version === 1 ? [] : ["source", "output"];
      if (
        (step.type === "filter" || step.type === "columns") &&
        "expression" in step
      ) {
        if (version < 3)
          throw new Error("Expressions require pipeline version 3 or later.");
        exactKeys(step, [
          "type",
          "enabled",
          "expression",
          "bindings",
          ...common,
        ]);
        if (typeof step.expression !== "string")
          throw new Error("Expression must be text.");
        const result: ExpressionStep = {
          type: step.type,
          enabled: step.enabled,
          source,
          output,
          expression: step.expression,
        };
        if ("bindings" in step) {
          if (!Array.isArray(step.bindings))
            throw new Error("Column bindings must be an array.");
          result.bindings = step.bindings.map((item): ColumnBinding => {
            const binding = record(item);
            exactKeys(binding, ["name", "column"]);
            if (typeof binding.name !== "string" || !binding.name)
              throw new Error("A bound column needs a name.");
            return {
              name: binding.name,
              column: column(binding.column, version),
            };
          });
          if (
            new Set(result.bindings.map((binding) => binding.name)).size !==
            result.bindings.length
          )
            throw new Error("Column binding names must be unique.");
        }
        return result;
      }
      if (step.type === "columns") {
        exactKeys(step, ["type", "enabled", "mode", "columns", ...common]);
        if (step.mode !== "keep" && step.mode !== "exclude")
          throw new Error('Column mode must be "keep" or "exclude".');
        return {
          type: step.type,
          enabled: step.enabled,
          source,
          output,
          mode: step.mode,
          columns: columns(step.columns, version),
        };
      }
      if (step.type === "pivot") {
        if (version < 3)
          throw new Error("Pivot steps require pipeline version 3 or later.");
        exactKeys(step, [
          "type",
          "enabled",
          "groupBy",
          "pivotColumn",
          "valueColumn",
          "aggregate",
          ...common,
        ]);
        if (
          step.aggregate !== "sum" &&
          step.aggregate !== "mean" &&
          step.aggregate !== "count" &&
          step.aggregate !== "min" &&
          step.aggregate !== "max"
        )
          throw new Error("Unknown pivot aggregation.");
        return {
          type: "pivot",
          enabled: step.enabled,
          source,
          output,
          groupBy: columns(step.groupBy, version),
          pivotColumn: column(step.pivotColumn, version),
          valueColumn: column(step.valueColumn, version),
          aggregate: step.aggregate,
        };
      }
      if (step.type !== "filter") throw new Error("Unknown step type.");
      exactKeys(step, [
        "type",
        "enabled",
        "column",
        "operator",
        "value",
        ...common,
      ]);
      if (typeof step.operator !== "string" || !operators.has(step.operator))
        throw new Error("Unknown filter operator.");
      const operator = step.operator as FilterOperator;
      const result: FilterStep = {
        type: "filter",
        enabled: step.enabled,
        source,
        output,
        column: column(step.column, version),
        operator,
      };
      if (operator === "isEmpty" || operator === "isNotEmpty") {
        if ("value" in step)
          throw new Error("Empty-cell filters do not take a value.");
        return result;
      }
      const value = step.value;
      if (
        typeof value !== "string" &&
        typeof value !== "boolean" &&
        !(typeof value === "number" && Number.isFinite(value))
      )
        throw new Error("A finite number, text or boolean value is required.");
      if (
        ["gt", "ge", "lt", "le"].includes(operator) &&
        typeof value !== "number"
      )
        throw new Error("Ordered comparisons require a numeric value.");
      if (
        ["contains", "startsWith", "endsWith"].includes(operator) &&
        typeof value !== "string"
      )
        throw new Error("Text filters require a text value.");
      result.value = value;
      return result;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new Error(`Step ${index + 1}: ${error.message}`, { cause: error });
    }
  });
  const options = {
    columnNames: headers.columnNames,
    rowLabels: headers.rowLabels,
  };
  if (version !== 4) return { version: 3, headers: options, steps };
  if (!Array.isArray(data.tables))
    throw new Error("Pipeline tables must be an array.");
  const names = new Set([SOURCE_TABLE]);
  const tables = data.tables.map((raw): TableTarget => {
    const target = record(raw);
    exactKeys(target, ["source", "name", "sql"]);
    if (target.sql !== undefined && typeof target.sql !== "string")
      throw new Error("A table SQL script must be text.");
    if (typeof target.source !== "string" || !names.has(target.source))
      throw new Error(
        "A table source must be the original or an earlier result.",
      );
    if (
      typeof target.name !== "string" ||
      !target.name.trim() ||
      target.name !== target.name.trim() ||
      names.has(target.name)
    )
      throw new Error("Each result table needs a non-empty, unique name.");
    names.add(target.name);
    return {
      source: target.source,
      name: target.name,
      ...(target.sql?.trim() ? { sql: target.sql } : {}),
    };
  });
  for (const step of steps)
    if (
      step.source === SOURCE_TABLE ||
      !names.has(step.source) ||
      step.output.mode !== "replace"
    )
      throw new Error(
        "Operations must update a declared result table, never the original.",
      );
  return {
    version: 4,
    headers: options,
    tables,
    steps: tables.flatMap((table) =>
      steps.filter((step) => step.source === table.name),
    ),
  };
}

export function tablePipeline(pipeline: Pipeline): TablePipeline {
  if (pipeline.version === 4) return pipeline;
  interface Chain {
    logical: string;
    source: Chain | null;
    steps: PipelineStep[];
  }
  const chains: Chain[] = [];
  const current = new Map<string, Chain | null>([[SOURCE_TABLE, null]]);
  const available = new Set([SOURCE_TABLE]);
  const consumed = new Set<Chain>();
  for (const step of pipeline.steps) {
    if (!step.enabled && step.output.mode === "create") {
      const existing = current.get(step.output.name);
      if (existing) {
        existing.steps.push(step);
        continue;
      }
    }
    if (step.enabled) {
      if (!available.has(step.source))
        throw new Error(`Source table "${step.source}" does not exist.`);
      if (step.output.mode === "create") {
        if (available.has(step.output.name))
          throw new Error(`Table "${step.output.name}" already exists.`);
        available.add(step.output.name);
      }
    }
    if (!current.has(step.source))
      throw new Error(`Source table "${step.source}" does not exist.`);
    const input = current.get(step.source)!;
    const logical =
      step.output.mode === "create" ? step.output.name : step.source;
    let chain = input;
    if (step.output.mode === "create" || !chain || consumed.has(chain)) {
      chain = { logical, source: input, steps: [] };
      chains.push(chain);
      if (input) consumed.add(input);
      current.set(logical, chain);
    }
    chain.steps.push(step);
  }
  const reserved = new Set(
    chains
      .filter((chain) => current.get(chain.logical) === chain)
      .map((chain) =>
        chain.logical === SOURCE_TABLE ? "Result" : chain.logical,
      ),
  );
  const used = new Set([SOURCE_TABLE]);
  const names = new Map<Chain, string>();
  for (const chain of chains) {
    const final = current.get(chain.logical) === chain;
    const base = chain.logical === SOURCE_TABLE ? "Result" : chain.logical;
    let name = final ? base : `${base} intermediate`;
    let suffix = 2;
    while (used.has(name) || (!final && reserved.has(name)))
      name = `${base} (${suffix++})`;
    used.add(name);
    names.set(chain, name);
  }
  return {
    version: 4,
    headers: { ...pipeline.headers },
    tables: chains.map((chain) => ({
      source: chain.source ? names.get(chain.source)! : SOURCE_TABLE,
      name: names.get(chain)!,
    })),
    steps: chains.flatMap((chain) =>
      chain.steps.map((step) => ({
        ...step,
        source: names.get(chain)!,
        output: { mode: "replace" as const },
      })),
    ),
  };
}

export interface PipelineTable {
  data: Table;
  rows: Int32Array | null;
  columns: ColumnRef[];
  indices: Map<ColumnRef, number>;
  columnNames: boolean;
  rowLabels: boolean;
  pivoted: boolean;
}

/** A table whose first row holds the column names, as returned by SQL. */
export function namedTable(data: Table): PipelineTable {
  const columns = Array.from({ length: data.columnCount }, (_, index) => index);
  return {
    data,
    columns,
    indices: new Map(columns.map((index) => [index, index])),
    rows: null,
    columnNames: true,
    rowLabels: false,
    pivoted: false,
  };
}

export interface PipelineColumn {
  source: ColumnRef;
  letter: string;
  name: string | null;
}

export function pipelineColumns(table: PipelineTable): PipelineColumn[] {
  return table.columns.map((source) => {
    const index = table.indices.get(source)!;
    const value = table.columnNames ? cell(table.data, 0, index) : null;
    return {
      source,
      letter: columnLetter(index),
      name: value === null || value === "" ? null : String(value),
    };
  });
}

const maxPivotCells = 20_000_000;

function pivotTable(input: PipelineTable, step: PivotStep): PipelineTable {
  const index = (ref: ColumnRef) => input.indices.get(ref)!;
  const groupIndices = step.groupBy.map(index);
  const categoryIndex = index(step.pivotColumn);
  const valueIndex = index(step.valueColumn);
  const groupColumns = step.groupBy.map((ref) => `g:${JSON.stringify(ref)}`);
  const categories = new Map<string, CellValue>();
  const groups = new Map<
    string,
    {
      keys: CellValue[];
      values: Map<
        string,
        { count: number; sum: number; min: number; max: number }
      >;
    }
  >();
  const offset = input.columnNames && input.data.rows.length > 0 ? 1 : 0;
  const rowCount =
    input.rows?.length ?? Math.max(0, input.data.rows.length - offset);
  for (let row = 0; row < rowCount; row++) {
    const sourceRow = input.rows ? input.rows[row]! : row + offset;
    const keys = groupIndices.map((col) => cell(input.data, sourceRow, col));
    const category = cell(input.data, sourceRow, categoryIndex);
    if (
      [...keys, category].some(
        (value) => typeof value === "number" && !Number.isFinite(value),
      )
    )
      throw new Error("Pivot keys must be finite values.");
    const groupKey = JSON.stringify(keys);
    const categoryKey = `p:${JSON.stringify([step.pivotColumn, category])}`;
    categories.set(categoryKey, category);
    let group = groups.get(groupKey);
    if (!group) {
      group = { keys, values: new Map() };
      groups.set(groupKey, group);
    }
    if (groups.size * (groupColumns.length + categories.size) > maxPivotCells)
      throw new Error("Pivot result is too large.");
    let aggregate = group.values.get(categoryKey);
    if (!aggregate) {
      aggregate = { count: 0, sum: 0, min: Infinity, max: -Infinity };
      group.values.set(categoryKey, aggregate);
    }
    const value = cell(input.data, sourceRow, valueIndex);
    if (step.aggregate === "count") {
      if (value !== null && value !== "") aggregate.count++;
    } else {
      const number = toNumber(value);
      if (number !== null) {
        aggregate.count++;
        if (step.aggregate === "sum" || step.aggregate === "mean") {
          aggregate.sum += number;
          if (!Number.isFinite(aggregate.sum))
            throw new Error("Pivot numeric aggregation overflowed.");
        }
        aggregate.min = Math.min(aggregate.min, number);
        aggregate.max = Math.max(aggregate.max, number);
      }
    }
  }
  const categoryKeys = [...categories.keys()];
  const labels = step.groupBy.map((ref) => {
    const col = index(ref);
    const title = input.columnNames ? cell(input.data, 0, col) : null;
    return title === null || title === "" ? columnLetter(col) : String(title);
  });
  for (const value of categories.values())
    labels.push(
      value === null ? "(null)" : value === "" ? "(empty)" : String(value),
    );
  const used = new Set<string>();
  const header = labels.map((label) => {
    let name = label;
    let suffix = 2;
    while (used.has(name)) name = `${label} (${suffix++})`;
    used.add(name);
    return name;
  });
  const rows: CellValue[][] = [header];
  for (const group of groups.values()) {
    rows.push([
      ...group.keys,
      ...categoryKeys.map((key) => {
        const aggregate = group.values.get(key);
        if (!aggregate) return null;
        if (step.aggregate === "count") return aggregate.count;
        if (aggregate.count === 0) return null;
        if (step.aggregate === "sum") return aggregate.sum;
        if (step.aggregate === "mean") return aggregate.sum / aggregate.count;
        if (step.aggregate === "min") return aggregate.min;
        return aggregate.max;
      }),
    ]);
  }
  const refs = [...groupColumns, ...categoryKeys];
  return {
    data: createTable(input.data.name, rows),
    rows: null,
    columns: refs,
    indices: new Map(refs.map((ref, position) => [ref, position])),
    columnNames: true,
    rowLabels: false,
    pivoted: true,
  };
}

/** Filters and projections share input values; pivot results are materialized. */
export function runPipelineTables(
  table: Table,
  pipeline: Pipeline,
  onStep?: (
    index: number,
    output: PipelineTable,
    boundStep: PipelineStep,
  ) => void,
  sqlResults?: ReadonlyMap<string, Table>,
): Map<string, PipelineTable> {
  const tables = new Map<string, PipelineTable>([
    [
      SOURCE_TABLE,
      {
        data: table,
        columns: Array.from({ length: table.columnCount }, (_, index) => index),
        indices: new Map(
          Array.from({ length: table.columnCount }, (_, index) => [
            index,
            index,
          ]),
        ),
        rows: null,
        columnNames: pipeline.headers.columnNames,
        rowLabels: pipeline.headers.rowLabels,
        pivoted: false,
      },
    ],
  ]);
  const indexed = [...pipeline.steps.entries()];
  const operations: (
    { target: TableTarget } | { index: number; step: PipelineStep }
  )[] =
    pipeline.version === 4
      ? pipeline.tables.flatMap((target) => [
          { target },
          ...indexed
            .filter(([, step]) => step.source === target.name)
            .map(([index, step]) => ({ index, step })),
        ])
      : indexed.map(([index, step]) => ({ index, step }));
  for (const operation of operations) {
    if ("target" in operation) {
      const { name, source, sql } = operation.target;
      const input = tables.get(source);
      if (!input || tables.has(name))
        throw new Error(
          `Invalid result table "${name}" or source "${source}".`,
        );
      tables.set(
        name,
        sql
          ? namedTable(
              sqlResults?.get(name) ?? { name, rows: [], columnCount: 0 },
            )
          : input,
      );
      continue;
    }
    const { index, step } = operation;
    if (!step.enabled) continue;
    const input = tables.get(step.source);
    if (!input)
      throw new Error(
        `Step ${index + 1}: source table "${step.source}" does not exist.`,
      );
    if (step.output.mode === "create" && tables.has(step.output.name))
      throw new Error(
        `Step ${index + 1}: table "${step.output.name}" already exists.`,
      );
    let { rows, columns } = input;
    let resolved:
      ColumnsStep | PivotStep | { type: "filter"; condition: Condition };
    let boundStep = step;
    if ("expression" in step) {
      try {
        const schema = pipelineColumns(input);
        if (step.type === "filter") {
          const compiled = compileFilter(
            step.expression,
            schema,
            step.bindings,
          );
          boundStep = { ...step, bindings: compiled.bindings };
          resolved = { type: "filter", condition: compiled.condition };
        } else {
          const compiled = compileSelection(
            step.expression,
            schema,
            step.bindings,
          );
          boundStep = { ...step, bindings: compiled.bindings };
          resolved = {
            type: "columns",
            enabled: step.enabled,
            source: step.source,
            output: step.output,
            mode: compiled.mode,
            columns: compiled.columns,
          };
        }
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        throw new Error(`Step ${index + 1}: ${error.message}`, {
          cause: error,
        });
      }
    } else if (step.type === "filter")
      resolved = {
        type: "filter",
        condition: {
          type: "comparison",
          column: step.column,
          operator: step.operator,
          ...(step.value === undefined ? {} : { value: step.value }),
        },
      };
    else resolved = step;
    const referenced =
      resolved.type === "filter"
        ? "column" in step
          ? [step.column]
          : []
        : resolved.type === "columns"
          ? resolved.columns
          : [...resolved.groupBy, resolved.pivotColumn, resolved.valueColumn];
    const available = new Set(columns);
    for (const source of referenced) {
      if (!input.indices.has(source))
        throw new Error(
          `Step ${index + 1}: source column ${source} does not exist.`,
        );
      if (!available.has(source))
        throw new Error(
          `Step ${index + 1}: source column ${source} was removed by an earlier step.`,
        );
    }
    let result: PipelineTable;
    if (resolved.type === "pivot") {
      result = pivotTable(input, resolved);
    } else if (resolved.type === "columns") {
      const selected = new Set(resolved.columns);
      columns =
        resolved.mode === "keep"
          ? [...resolved.columns]
          : columns.filter((source) => !selected.has(source));
      result = { ...input, columns };
    } else {
      const kept: number[] = [];
      const offset = input.columnNames && input.data.rows.length > 0 ? 1 : 0;
      const count =
        rows?.length ?? Math.max(0, input.data.rows.length - offset);
      for (let index = 0; index < count; index++) {
        const source = rows ? rows[index]! : index + offset;
        if (
          evaluateCondition(resolved.condition, (ref) =>
            cell(input.data, source, input.indices.get(ref)!),
          )
        )
          kept.push(source);
      }
      rows = Int32Array.from(kept);
      result = { ...input, rows };
    }
    tables.set(
      step.output.mode === "create" ? step.output.name : step.source,
      result,
    );
    onStep?.(index, result, boundStep);
  }
  return tables;
}

export function runPipeline(
  table: Table,
  pipeline: Pipeline,
  tableName = SOURCE_TABLE,
): PipelineTable {
  const result = runPipelineTables(table, pipeline).get(tableName);
  if (!result) throw new Error(`Table "${tableName}" does not exist.`);
  return result;
}
