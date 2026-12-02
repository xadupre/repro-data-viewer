import { toNumber } from "./analysis";
import type { CellValue } from "./workbook";
import type { ColumnRef, FilterOperator, PipelineColumn } from "./pipeline";

export interface ColumnBinding {
  name: string;
  column: ColumnRef;
}

export type Condition =
  | {
      type: "comparison";
      column: ColumnRef;
      operator: FilterOperator;
      value?: string | number | boolean;
    }
  | { type: "and"; operands: Condition[] }
  | { type: "or"; operands: Condition[] }
  | { type: "not"; operand: Condition };

interface Token {
  kind: "name" | "string" | "number" | "column" | "symbol" | "end";
  text: string;
  position: number;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let position = 0;
  while (position < text.length) {
    if (/\s/.test(text[position]!)) {
      position++;
      continue;
    }
    const start = position;
    const char = text[position]!;
    if (char === "'" || char === '"' || char === "`") {
      position++;
      let value = "";
      let closed = false;
      while (position < text.length) {
        const next = text[position++]!;
        if (next === char) {
          if (text[position] === char) {
            value += char;
            position++;
            continue;
          }
          closed = true;
          break;
        }
        if (next === "\\" && char !== "`") {
          const escape = text[position++];
          const escapes: Record<string, string> = {
            n: "\n",
            r: "\r",
            t: "\t",
            b: "\b",
            f: "\f",
            "\\": "\\",
            '"': '"',
            "'": "'",
            "/": "/",
          };
          if (escape === "u") {
            const hex = text.slice(position, position + 4);
            if (!/^[\da-f]{4}$/i.test(hex))
              throw new Error(
                `Invalid Unicode escape at position ${position + 1}.`,
              );
            value += String.fromCharCode(parseInt(hex, 16));
            position += 4;
          } else if (escape !== undefined && escape in escapes)
            value += escapes[escape];
          else
            throw new Error(`Invalid string escape at position ${position}.`);
        } else value += next;
      }
      if (!closed)
        throw new Error(`Unterminated quote at position ${start + 1}.`);
      tokens.push({
        kind: char === "`" ? "column" : "string",
        text: value,
        position: start,
      });
      continue;
    }
    const number = text
      .slice(position)
      .match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
    if (number) {
      position += number[0].length;
      tokens.push({ kind: "number", text: number[0], position: start });
      continue;
    }
    const name = text.slice(position).match(/^[\p{L}_][\p{L}\p{N}_]*/u);
    if (name) {
      position += name[0].length;
      tokens.push({ kind: "name", text: name[0], position: start });
      continue;
    }
    const symbol = text
      .slice(position)
      .match(/^(?:>=|<=|!=|<>|==|&&|\|\||[=><!(),*])/);
    if (!symbol)
      throw new Error(
        `Unexpected character "${char}" at position ${start + 1}.`,
      );
    position += symbol[0].length;
    tokens.push({ kind: "symbol", text: symbol[0], position: start });
  }
  tokens.push({ kind: "end", text: "", position: text.length });
  return tokens;
}

class Parser {
  private readonly tokens: Token[];
  private index = 0;
  private depth = 0;
  readonly bindings = new Map<string, ColumnRef>();

  constructor(
    text: string,
    private readonly schema: PipelineColumn[],
    private readonly previous: ColumnBinding[],
  ) {
    this.tokens = tokenize(text);
  }

  private get current(): Token {
    return this.tokens[this.index]!;
  }

  private fail(message: string): never {
    throw new Error(`${message} at position ${this.current.position + 1}.`);
  }

  accept(text: string): boolean {
    const token = this.current;
    if (
      (token.kind === "name" || token.kind === "symbol") &&
      token.text.toLowerCase() === text.toLowerCase()
    ) {
      this.index++;
      return true;
    }
    return false;
  }

  private require(text: string): void {
    if (!this.accept(text)) this.fail(`Expected "${text}"`);
  }

  end(): void {
    if (this.current.kind !== "end") this.fail("Unexpected token");
  }

  private resolve(name: string): ColumnRef {
    const bound = this.previous.find((binding) => binding.name === name);
    if (bound) {
      if (!this.schema.some((column) => column.source === bound.column))
        this.fail(`Column "${name}" is no longer available`);
      this.bindings.set(name, bound.column);
      return bound.column;
    }
    let columns = this.schema.filter((column) => column.name === name);
    if (columns.length === 0)
      columns = this.schema.filter((column) => column.letter === name);
    if (columns.length !== 1)
      this.fail(
        columns.length
          ? `Ambiguous column "${name}"; use col(reference)`
          : `Unknown column "${name}"`,
      );
    const ref = columns[0]!.source;
    this.bindings.set(name, ref);
    return ref;
  }

  column(): ColumnRef {
    if (
      this.current.kind === "name" &&
      this.current.text.toLowerCase() === "col" &&
      this.tokens[this.index + 1]?.text === "("
    ) {
      this.index += 2;
      const token = this.current;
      let ref: ColumnRef;
      if (
        token.kind === "number" &&
        Number.isSafeInteger(Number(token.text)) &&
        Number(token.text) >= 0
      )
        ref = Number(token.text);
      else if (token.kind === "string") ref = token.text;
      else this.fail("Expected a column reference");
      this.index++;
      this.require(")");
      if (!this.schema.some((column) => column.source === ref))
        this.fail(`Column ${JSON.stringify(ref)} is unavailable`);
      return ref;
    }
    const token = this.current;
    if (
      token.kind !== "name" &&
      token.kind !== "column" &&
      token.kind !== "string"
    )
      this.fail("Expected a column name");
    this.index++;
    return this.resolve(token.text);
  }

  selection(): { mode: "keep" | "exclude"; columns: ColumnRef[] } {
    if (this.accept("none")) {
      this.end();
      return { mode: "keep", columns: [] };
    }
    const all = this.accept("*");
    if (all && this.current.kind === "end")
      return {
        mode: "keep",
        columns: this.schema.map((column) => column.source),
      };
    if (all) this.require("except");
    const columns = [this.column()];
    while (this.accept(",")) columns.push(this.column());
    this.end();
    if (new Set(columns).size !== columns.length) this.fail("Duplicate column");
    return { mode: all ? "exclude" : "keep", columns };
  }

  expression(): Condition {
    return this.or();
  }

  private or(): Condition {
    const operands = [this.and()];
    while (this.accept("or") || this.accept("||")) operands.push(this.and());
    return operands.length === 1 ? operands[0]! : { type: "or", operands };
  }

  private and(): Condition {
    const operands = [this.unary()];
    while (this.accept("and") || this.accept("&&")) operands.push(this.unary());
    return operands.length === 1 ? operands[0]! : { type: "and", operands };
  }

  private unary(): Condition {
    if (++this.depth > 128) this.fail("Expression nesting is too deep");
    let node: Condition;
    if (this.accept("not") || this.accept("!"))
      node = { type: "not", operand: this.unary() };
    else if (this.accept("(")) {
      node = this.or();
      this.require(")");
    } else node = this.comparison();
    this.depth--;
    return node;
  }

  private comparison(): Condition {
    const column = this.column();
    if (this.accept("is")) {
      const invert = this.accept("not");
      if (!this.accept("empty") && !this.accept("null"))
        this.fail('Expected "empty" or "null"');
      return {
        type: "comparison",
        column,
        operator: invert ? "isNotEmpty" : "isEmpty",
      };
    }
    const operators: Record<string, FilterOperator> = {
      "=": "eq",
      "==": "eq",
      "!=": "ne",
      "<>": "ne",
      ">": "gt",
      ">=": "ge",
      "<": "lt",
      "<=": "le",
      contains: "contains",
      startswith: "startsWith",
      endswith: "endsWith",
    };
    const token = this.current;
    const key = token.text.toLowerCase();
    const operator =
      (token.kind === "symbol" || token.kind === "name") &&
      Object.hasOwn(operators, key)
        ? operators[key]
        : undefined;
    if (!operator) this.fail("Expected a comparison operator");
    this.index++;
    const literal = this.current;
    let value: string | number | boolean;
    if (literal.kind === "string") value = literal.text;
    else if (literal.kind === "number" && Number.isFinite(Number(literal.text)))
      value = Number(literal.text);
    else if (literal.kind === "name" && /^(true|false)$/i.test(literal.text))
      value = literal.text.toLowerCase() === "true";
    else this.fail("Expected text, a finite number or a boolean");
    this.index++;
    if (
      ["gt", "ge", "lt", "le"].includes(operator) &&
      typeof value !== "number"
    )
      this.fail("Ordered comparisons require a number");
    if (
      ["contains", "startsWith", "endsWith"].includes(operator) &&
      typeof value !== "string"
    )
      this.fail("Text comparisons require text");
    return { type: "comparison", column, operator, value };
  }
}

export function compileFilter(
  text: string,
  schema: PipelineColumn[],
  bindings: ColumnBinding[] = [],
) {
  const parser = new Parser(text, schema, bindings);
  const condition = parser.expression();
  parser.end();
  return {
    condition,
    bindings: [...parser.bindings].map(([name, column]) => ({ name, column })),
  };
}

export function compileSelection(
  text: string,
  schema: PipelineColumn[],
  bindings: ColumnBinding[] = [],
) {
  const parser = new Parser(text, schema, bindings);
  const selection = parser.selection();
  return {
    ...selection,
    bindings: [...parser.bindings].map(([name, column]) => ({ name, column })),
  };
}

export function compareValue(
  value: CellValue,
  operator: FilterOperator,
  expected?: string | number | boolean,
): boolean {
  const empty = value === null || value === "";
  if (operator === "isEmpty") return empty;
  if (operator === "isNotEmpty") return !empty;
  if (empty) return false;
  const actual =
    typeof expected === "number" && typeof value !== "boolean"
      ? toNumber(value)
      : value;
  if (typeof actual !== typeof expected) return false;
  switch (operator) {
    case "eq":
      return actual === expected;
    case "ne":
      return actual !== null && actual !== expected;
    case "gt":
      return (
        typeof actual === "number" &&
        typeof expected === "number" &&
        actual > expected
      );
    case "ge":
      return (
        typeof actual === "number" &&
        typeof expected === "number" &&
        actual >= expected
      );
    case "lt":
      return (
        typeof actual === "number" &&
        typeof expected === "number" &&
        actual < expected
      );
    case "le":
      return (
        typeof actual === "number" &&
        typeof expected === "number" &&
        actual <= expected
      );
    case "contains":
      return (
        typeof value === "string" &&
        typeof expected === "string" &&
        value.includes(expected)
      );
    case "startsWith":
      return (
        typeof value === "string" &&
        typeof expected === "string" &&
        value.startsWith(expected)
      );
    case "endsWith":
      return (
        typeof value === "string" &&
        typeof expected === "string" &&
        value.endsWith(expected)
      );
  }
}

export function evaluateCondition(
  condition: Condition,
  read: (column: ColumnRef) => CellValue,
): boolean {
  if (condition.type === "not")
    return !evaluateCondition(condition.operand, read);
  if (condition.type === "and")
    return condition.operands.every((operand) =>
      evaluateCondition(operand, read),
    );
  if (condition.type === "or")
    return condition.operands.some((operand) =>
      evaluateCondition(operand, read),
    );
  return compareValue(
    read(condition.column),
    condition.operator,
    condition.value,
  );
}
