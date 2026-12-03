import { SOURCE_TABLE } from "./pipeline";
import { SheetView } from "./view";
import { createTablesWorkbook } from "./workbook";

export class WorkbookView {
  private readonly removed = new Map<string, Set<string>>();

  constructor(
    private readonly sheets: string[],
    private readonly getView: (sheet: string) => SheetView,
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

  workbook() {
    return createTablesWorkbook(
      this.tables().map(({ sheet, table }) =>
        this.getView(sheet).exportTable(table),
      ),
    );
  }
}
