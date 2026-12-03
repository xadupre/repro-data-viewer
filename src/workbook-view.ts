import { PipelineTable, SOURCE_TABLE, tablePipeline } from "./pipeline";
import { SqlEngine, createSqlEngine, parseSqlScript } from "./sql";
import { SheetView } from "./view";
import { createTable, createTablesWorkbook } from "./workbook";

export class WorkbookView {
  private readonly removed = new Map<string, Set<string>>();
  /** Tables copied into the SQL engine, by lower-case name. */
  private readonly loaded = new Map<
    string,
    { name: string; snapshot: PipelineTable }
  >();
  private engine?: SqlEngine;

  constructor(
    private readonly sheets: string[],
    private readonly getView: (sheet: string) => SheetView,
    private readonly createEngine: () => SqlEngine = createSqlEngine,
  ) {}

  tables() {
    return this.sheets.flatMap((sheet) =>
      this.getView(sheet)
        .tableNames()
        .filter((table) => !this.removed.get(sheet)?.has(table))
        .map((table) => ({ sheet, table, original: table === SOURCE_TABLE })),
    );
  }

  /** Visible tables, named as in the sidebar, with their column names. */
  sqlTables() {
    return this.tables().map(({ sheet, table, original }) => ({
      name: original ? sheet : table,
      kind: original ? "sheet" : "table",
      columns: this.getView(sheet).tableColumns(table),
    }));
  }

  remove(sheet: string, table: string): void {
    if (
      !this.tables().some(
        (entry) => entry.sheet === sheet && entry.table === table,
      )
    )
      throw new Error(`Table "${table}" does not exist in the viewer.`);
    const removed = this.removed.get(sheet) ?? new Set<string>();
    removed.add(table);
    this.removed.set(sheet, removed);
  }

  /** Copies the visible tables but `skip` into SQLite when they changed. */
  private sync(engine: SqlEngine, skip: { sheet: string; table: string }) {
    const wanted = new Set<string>();
    for (const { sheet, table, original } of this.tables()) {
      const name = original ? sheet : table;
      const key = name.toLowerCase();
      if ((sheet === skip.sheet && table === skip.table) || wanted.has(key))
        continue;
      wanted.add(key);
      const view = this.getView(sheet);
      const snapshot = view.tableSnapshot(table)!;
      const current = this.loaded.get(key);
      if (current?.snapshot === snapshot && current.name === name) continue;
      const { columns, rows } = view.sqlData(table);
      engine.setTable(name, columns, rows);
      this.loaded.set(key, { name, snapshot });
    }
    for (const [key, { name }] of this.loaded)
      if (!wanted.has(key)) {
        engine.removeTable(name);
        this.loaded.delete(key);
      }
  }

  /** Runs a table's SQL script and stores it with its result. */
  runSql(sheet: string, table: string, script: string): void {
    const { statements, errors } = parseSqlScript(script);
    if (errors.length) throw new Error(errors.join(" "));
    if (!statements.length)
      throw new Error("Write at least one name = <sql> statement.");
    const view = this.getView(sheet);
    const pipeline = tablePipeline(view.processing());
    const target = pipeline.tables.find((item) => item.name === table);
    if (!target) throw new Error(`Table "${table}" does not exist.`);
    this.engine ??= this.createEngine();
    this.sync(this.engine, { sheet, table });
    const result = this.engine.run(
      statements.map(({ name, sql }) => ({ name, sql })),
    );
    target.sql = script;
    view.setSqlResult(
      table,
      createTable(table, [result.columns, ...result.rows]),
    );
    view.setPipeline(pipeline);
  }

  /** Columns of a table's SQL variables, for completion; never runs SQL. */
  describeSql(sheet: string, table: string, script: string) {
    const statements = parseSqlScript(script).statements.filter(
      ({ name, sql }) => name && sql,
    );
    if (!statements.length) return [];
    this.engine ??= this.createEngine();
    this.sync(this.engine, { sheet, table });
    return this.engine.describe(
      statements.map(({ name, sql }) => ({ name, sql })),
    );
  }

  /** Runs every SQL table in order; returns error messages by sheet. */
  runAllSql(): Map<string, string> {
    const errors = new Map<string, string>();
    for (const sheet of this.sheets) {
      const view = this.getView(sheet);
      for (const target of tablePipeline(view.processing()).tables) {
        if (!target.sql || this.removed.get(sheet)?.has(target.name)) continue;
        try {
          this.runSql(sheet, target.name, target.sql);
        } catch (error) {
          const message = `${target.name}: ${error instanceof Error ? error.message : String(error)}`;
          errors.set(
            sheet,
            [errors.get(sheet), message].filter(Boolean).join(" "),
          );
        }
      }
    }
    return errors;
  }

  /** Saves visible tables, and SQL scripts in a very hidden sheet. */
  workbook() {
    const entries = this.tables();
    const sql = entries.flatMap(({ sheet, table }, index) => {
      const script = tablePipeline(
        this.getView(sheet).processing(),
      ).tables.find((target) => target.name === table)?.sql;
      if (!script) return [];
      const source = entries.findIndex(
        (entry) => entry.sheet === sheet && entry.original,
      );
      return [
        { table: index, source: source < 0 ? null : source, sql: script },
      ];
    });
    return createTablesWorkbook(
      entries.map(({ sheet, table }) => this.getView(sheet).exportTable(table)),
      sql,
    );
  }
}
