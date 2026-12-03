import { createRequire } from "node:module";
import * as path from "node:path";
import { CellValue } from "./workbook";

const load = createRequire(__filename);
const root = path.resolve(__dirname, "../..");

export interface SqlStatement {
  name: string;
  sql: string;
}

/** In-memory SQLite database implemented by the native addon. */
export interface SqlEngine {
  setTable(name: string, columns: string[], rows: CellValue[][]): void;
  removeTable(name: string): void;
  tables(): string[];
  run(statements: SqlStatement[]): { columns: string[]; rows: CellValue[][] };
  /** Columns of the leading valid statements, without running them. */
  describe(statements: SqlStatement[]): { name: string; columns: string[] }[];
}

export function createSqlEngine(): SqlEngine {
  const addon = load(
    path.join(root, "native", "build", "Release", "sqlengine.node"),
  ) as { SqlEngine: new () => SqlEngine };
  return new addon.SqlEngine();
}

/** Same parser as the webview editor, so both validate scripts alike. */
export const parseSqlScript = (
  load(path.join(root, "media", "sql-editor.js")) as {
    parseSqlScript: (text: string) => {
      statements: SqlStatement[];
      errors: string[];
    };
  }
).parseSqlScript;
