import * as fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import ExcelJS from "exceljs";
import { computeCorrelation, computeHistograms } from "./analysis";
import { SOURCE_TABLE, parsePipeline, tablePipeline } from "./pipeline";
import { PipelineStore } from "./pipeline-store";
import { Selection, SheetView, SortKey } from "./view";
import { WorkbookView } from "./workbook-view";
import {
  CellValue,
  Table,
  createRangeWorkbook,
  detectHeaders,
  SavedSql,
  getSheetInfo,
  parseCellInput,
  sqlFromWorkbook,
  tableFromCsv,
  tablesFromJson,
  tablesFromWorkbook,
  toCsv,
  toMarkdownTable,
  toTabSeparated,
} from "./workbook";

const viewType = "excelSheetViewer.workbook";
const csvViewType = "excelSheetViewer.csv";
const jsonViewType = "excelSheetViewer.json";
const supportedExtensions = [".xlsx", ".csv", ".json"];

function extension(uri: vscode.Uri): string {
  return path.extname(uri.path).toLowerCase();
}

function isCsv(uri: vscode.Uri): boolean {
  return extension(uri) === ".csv";
}

class ExcelDocument implements vscode.CustomDocument {
  private readonly disposeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = this.disposeEmitter.event;

  constructor(
    readonly uri: vscode.Uri,
    readonly tables: Table[],
    readonly modifiedAt: number,
    readonly size: number,
    /** SQL tables saved in the workbook, with their last saved values. */
    readonly sqlTables: (SavedSql & { source: string; data: Table })[] = [],
  ) {}

  dispose(): void {
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
  }
}

class ExcelEditorProvider implements vscode.CustomReadonlyEditorProvider<ExcelDocument> {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly pipelines: PipelineStore,
  ) {}

  async openCustomDocument(uri: vscode.Uri): Promise<ExcelDocument> {
    if (uri.scheme !== "file")
      throw new Error("Only local files are supported.");
    const stat = await fs.stat(uri.fsPath);
    let tables: Table[];
    let sqlTables: ConstructorParameters<typeof ExcelDocument>[4] = [];
    const name = path.basename(uri.fsPath, path.extname(uri.fsPath));
    if (isCsv(uri)) {
      tables = [tableFromCsv(name, await fs.readFile(uri.fsPath, "utf8"))];
    } else if (extension(uri) === ".json") {
      tables = tablesFromJson(name, await fs.readFile(uri.fsPath, "utf8"));
    } else {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(uri.fsPath);
      tables = tablesFromWorkbook(workbook);
      const sheets = new Map(tables.map((table) => [table.name, table]));
      const restored = new Set<string>();
      for (const item of sqlFromWorkbook(workbook)) {
        const data = sheets.get(item.table);
        if (!data || restored.has(item.table)) continue;
        restored.add(item.table);
        sqlTables.push({ ...item, source: item.source ?? "", data });
      }
      tables = tables.filter((table) => !restored.has(table.name));
      // A SQL table belongs to its source sheet, or to the first sheet.
      sqlTables = sqlTables.map((item) => ({
        ...item,
        source: tables.some((table) => table.name === item.source)
          ? item.source
          : (tables[0]?.name ?? ""),
      }));
      if (!tables.length) {
        tables = sqlTables.map((item) => item.data);
        sqlTables = [];
      }
    }
    return new ExcelDocument(uri, tables, stat.mtimeMs, stat.size, sqlTables);
  }

  async resolveCustomEditor(
    document: ExcelDocument,
    panel: vscode.WebviewPanel,
  ): Promise<void> {
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [media],
    };
    panel.webview.html = renderHtml(
      panel.webview,
      vscode.Uri.joinPath(media, "app.js"),
      vscode.Uri.joinPath(media, "app.css"),
      vscode.Uri.joinPath(media, "processing.js"),
      vscode.Uri.joinPath(media, "number-format.js"),
      vscode.Uri.joinPath(media, "sql-editor.js"),
      vscode.Uri.joinPath(media, "icon.png"),
    );

    const views = new Map<string, SheetView>();
    const restoreErrors = new Map<string, string>();
    const getView = (sheet: unknown): SheetView => {
      if (typeof sheet !== "string") throw new Error("Missing sheet.");
      let view = views.get(sheet);
      if (!view) {
        const table = document.tables.find((item) => item.name === sheet);
        if (!table) throw new Error(`Sheet ${sheet} does not exist.`);
        const headers = detectHeaders(table);
        view = new SheetView(table, {
          columnNames: headers.columnNames !== null,
          rowLabels: headers.rowLabels,
        });
        try {
          const saved = this.pipelines.load(document.uri.toString(), sheet);
          view.setPipeline(tablePipeline(saved ?? view.processing()));
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          restoreErrors.set(
            sheet,
            `Saved processing was not applied: ${error.message}`,
          );
        }
        if (view.processing().version !== 4)
          view.setPipeline(tablePipeline(view.processing()));
        const restored = document.sqlTables.filter(
          (item) => item.source === sheet,
        );
        if (restored.length) {
          const pipeline = tablePipeline(view.processing());
          for (const item of restored) {
            view.setSqlResult(item.table, item.data);
            if (!pipeline.tables.some((target) => target.name === item.table))
              pipeline.tables.push({
                source: SOURCE_TABLE,
                name: item.table,
                sql: item.sql,
              });
          }
          try {
            view.setPipeline(pipeline);
          } catch (error) {
            if (!(error instanceof Error)) throw error;
            restoreErrors.set(
              sheet,
              `SQL tables saved in the workbook were not restored: ${error.message}`,
            );
          }
        }
        views.set(sheet, view);
      }
      return view;
    };
    const workbookView = new WorkbookView(
      document.tables.map((table) => table.name),
      getView,
    );
    const tableList = () => workbookView.tables();
    const postView = (sheet: string, view: SheetView, navigation?: unknown) =>
      panel.webview.postMessage({
        type: "view",
        sheet,
        version: view.version,
        rows: view.rowCount,
        columns: view.columnCount,
        rowOffset: view.rowOffset,
        columnOffset: view.columnOffset,
        titles: view.titles(),
        columnRefs: view.columnReferences(),
        corner: view.corner(),
        sort: view.displaySort(),
        pipeline: view.processing(),
        tables: tableList(),
        sqlTables: workbookView.sqlTables(),
        navigation,
        activeTable: view.selectedTable(),
        filtered: view.isFiltered(),
        pivoted: view.isPivoted(),
        stepPreviews: view.stepPreviews(),
        sourceColumns: view.sourceTitles(),
        pipelineError: restoreErrors.get(sheet),
      });

    const applyPipeline = (sheet: unknown, input: unknown, result?: unknown) =>
      applyChange(sheet, (view) => {
        view.setPipeline(tablePipeline(parsePipeline(input)));
        if (typeof result === "string" && view.tableNames().includes(result))
          view.setTable(result);
      });
    const applyChange = async (
      sheet: unknown,
      change: (view: SheetView) => void,
    ) => {
      if (typeof sheet !== "string") throw new Error("Missing sheet.");
      const view = getView(sheet);
      if (view.hasResultEdits()) {
        const answer = await vscode.window.showWarningMessage(
          "This will replace manual edits to result tables. Save the visible data first if you want to keep those edits.",
          { modal: true },
          "Continue",
        );
        if (answer !== "Continue") {
          await panel.webview.postMessage({
            type: "pipeline-cancelled",
            sheet,
          });
          return;
        }
      }
      change(view);
      restoreErrors.delete(sheet);
      await postView(sheet, view);
      try {
        await this.pipelines.save(
          document.uri.toString(),
          sheet,
          view.processing(),
        );
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        throw new Error(
          `Processing applied, but could not be saved: ${error.message}`,
          { cause: error },
        );
      }
      await panel.webview.postMessage({ type: "pipeline-saved", sheet });
    };

    let messages = Promise.resolve();
    panel.webview.onDidReceiveMessage((raw: unknown) => {
      messages = messages.then(async () => {
        if (!raw || typeof raw !== "object" || !("type" in raw)) return;
        const message = raw as Record<string, unknown>;
        try {
          switch (message.type) {
            case "ready":
              tableList();
              for (const [sheet, error] of workbookView.runAllSql())
                restoreErrors.set(
                  sheet,
                  [restoreErrors.get(sheet), `SQL failed: ${error}`]
                    .filter(Boolean)
                    .join(" "),
                );
              await panel.webview.postMessage({
                type: "workbook",
                name: path.basename(document.uri.fsPath),
                modifiedAt: document.modifiedAt,
                size: document.size,
                sheets: getSheetInfo(document.tables),
                tables: tableList(),
                sqlTables: workbookView.sqlTables(),
              });
              break;
            case "view": {
              const view = getView(message.sheet);
              if (typeof message.table === "string")
                view.setTable(message.table);
              await postView(message.sheet as string, view, message.navigation);
              break;
            }
            case "sql-describe":
              if (
                typeof message.sheet !== "string" ||
                typeof message.table !== "string" ||
                typeof message.sql !== "string"
              )
                break;
              {
                let variables: { name: string; columns: string[] }[] = [];
                try {
                  variables = workbookView.describeSql(
                    message.sheet,
                    message.table,
                    message.sql,
                  );
                } catch {
                  // Completion only: errors are reported when the SQL runs.
                }
                await panel.webview.postMessage({
                  type: "sql-variables",
                  sql: message.sql,
                  variables,
                });
              }
              break;
            case "pipeline-sql":
              if (
                typeof message.table !== "string" ||
                typeof message.sql !== "string"
              )
                throw new Error("Missing table or SQL.");
              await applyChange(message.sheet, () =>
                workbookView.runSql(
                  message.sheet as string,
                  message.table as string,
                  message.sql as string,
                ),
              );
              break;
            case "pipeline":
            case "pipeline-replay":
              await applyPipeline(
                message.sheet,
                message.pipeline,
                message.result,
              );
              break;
            case "table-remove":
              if (
                typeof message.sheet !== "string" ||
                typeof message.table !== "string"
              )
                throw new Error("Missing table or sheet name.");
              workbookView.remove(message.sheet, message.table);
              await panel.webview.postMessage({
                type: "tables",
                tables: tableList(),
                sqlTables: workbookView.sqlTables(),
              });
              break;
            case "save-workbook": {
              const target = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(
                  document.uri.fsPath.replace(/\.[^.]+$/, "") + "-view.xlsx",
                ),
                filters: { "Excel workbooks": ["xlsx"] },
                saveLabel: "Save",
              });
              if (!target) break;
              if (target.toString() === document.uri.toString())
                throw new Error(
                  "Choose a different file: Save cannot overwrite the source data.",
                );
              const buffer = await workbookView.workbook().xlsx.writeBuffer();
              await vscode.workspace.fs.writeFile(
                target,
                new Uint8Array(buffer),
              );
              void vscode.window.showInformationMessage(
                `Saved visible tables to ${path.basename(target.fsPath)}.`,
              );
              break;
            }
            case "table-select": {
              const view = getView(message.sheet);
              if (typeof message.table !== "string")
                throw new Error("Missing table name.");
              view.setTable(message.table);
              await postView(message.sheet as string, view);
              break;
            }
            case "cell-edit": {
              const view = getView(message.sheet);
              if (
                message.table !== view.selectedTable() ||
                message.version !== view.version
              )
                throw new Error(
                  "The view changed. Select the cell again before editing.",
                );
              const row = Number(message.row);
              const column = Number(message.column);
              const value = view.values({
                rows: [[row, row]],
                columns: [[column, column]],
              })[0]![0]!;
              const text = await vscode.window.showInputBox({
                title: "Edit cell",
                prompt:
                  "Text in double quotes, a number, true, false or null. The source file is unchanged.",
                value: JSON.stringify(value),
                validateInput: (input) => {
                  try {
                    parseCellInput(input);
                    return undefined;
                  } catch (error) {
                    if (!(error instanceof Error)) throw error;
                    return error.message;
                  }
                },
              });
              if (text !== undefined) {
                view.editCell(
                  row,
                  column,
                  parseCellInput(text),
                  Number(message.version),
                );
                await postView(
                  message.sheet as string,
                  view,
                  message.navigation,
                );
              }
              break;
            }
            case "sort": {
              const view = getView(message.sheet);
              view.sort(
                Array.isArray(message.keys) ? (message.keys as SortKey[]) : [],
              );
              await postView(message.sheet as string, view);
              break;
            }
            case "rows": {
              const view = getView(message.sheet);
              await panel.webview.postMessage({
                type: "rows",
                requestId: message.requestId,
                sheet: message.sheet,
                version: view.version,
                ...view.block(
                  Number(message.startRow),
                  Number(message.rowCount),
                  Number(message.startColumn),
                  Number(message.columnCount),
                ),
              });
              break;
            }
            case "copy":
            case "export":
            case "analysis": {
              const view = getView(message.sheet);
              const selection = message.selection as Selection;
              if (!selection || typeof selection !== "object")
                throw new Error("Missing selection.");
              if (message.type === "copy") {
                await vscode.env.clipboard.writeText(
                  message.format === "md"
                    ? toMarkdownTable(view.valuesWithHeaders(selection))
                    : toTabSeparated(view.values(selection)),
                );
              } else if (message.type === "export") {
                await exportRange(
                  document,
                  message.sheet as string,
                  view.valuesWithHeaders(selection),
                  message.format,
                );
              } else {
                const kind = message.kind;
                if (kind !== "histogram" && kind !== "correlation")
                  throw new Error("Unsupported analysis.");
                const rows = view.values(selection);
                const names = view.columnNames(selection);
                await panel.webview.postMessage({
                  type: "analysis",
                  kind,
                  sheet: message.sheet,
                  result:
                    kind === "histogram"
                      ? computeHistograms(rows, names)
                      : computeCorrelation(rows, names),
                });
              }
              break;
            }
          }
        } catch (error) {
          await panel.webview.postMessage({
            type:
              typeof message.type === "string" &&
              message.type.startsWith("pipeline")
                ? "pipeline-error"
                : "error",
            sheet: message.sheet,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    });
  }
}

async function exportRange(
  document: ExcelDocument,
  sheet: string,
  rows: CellValue[][],
  format: unknown,
): Promise<void> {
  if (format !== "csv" && format !== "xlsx" && format !== "md")
    throw new Error("Unsupported export format.");
  const source = document.uri.fsPath;
  const baseName = path.basename(source, path.extname(source));
  const safeSheet = sheet.replace(/[\\/:*?"<>|]/g, "_");
  const target = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(
      path.join(path.dirname(source), `${baseName}-${safeSheet}.${format}`),
    ),
    filters:
      format === "csv"
        ? { "CSV files": ["csv"] }
        : format === "xlsx"
          ? { "Excel workbooks": ["xlsx"] }
          : { "Markdown files": ["md"] },
    saveLabel: "Export",
  });
  if (!target) return;
  if (format === "csv") {
    await vscode.workspace.fs.writeFile(
      target,
      new TextEncoder().encode("\ufeff" + toCsv(rows)),
    );
  } else if (format === "xlsx") {
    const buffer = await createRangeWorkbook(sheet, rows).xlsx.writeBuffer();
    await vscode.workspace.fs.writeFile(target, new Uint8Array(buffer));
  } else {
    await vscode.workspace.fs.writeFile(
      target,
      new TextEncoder().encode(toMarkdownTable(rows)),
    );
  }
  void vscode.window.showInformationMessage(
    `Exported ${rows.length} rows to ${path.basename(target.fsPath)}.`,
  );
}

function renderHtml(
  webview: vscode.Webview,
  scriptUri: vscode.Uri,
  styleUri: vscode.Uri,
  processingUri: vscode.Uri,
  numberFormatUri: vscode.Uri,
  sqlEditorUri: vscode.Uri,
  iconUri: vscode.Uri,
): string {
  const nonce = randomBytes(18).toString("base64");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource}; img-src ${webview.cspSource};">
  <link rel="stylesheet" href="${webview.asWebviewUri(styleUri)}">
  <title>ReproDataViewer</title>
</head>
<body>
  <header><img id="app-logo" src="${webview.asWebviewUri(iconUri)}" alt=""><strong>ReproDataViewer</strong><span id="filename">Loading workbook…</span></header>
  <main>
    <aside id="sidebar" aria-label="Workbook information and worksheets">
      <div class="processing-actions">
        <button type="button" id="workbook-save" disabled>Save</button>
      </div>
      <details class="sidebar-section file-info" open>
        <summary>File information</summary>
        <dl><dt>Name</dt><dd id="file-name">—</dd><dt>Size</dt><dd id="file-size">—</dd><dt>Modified</dt><dd id="file-date">—</dd></dl>
      </details>
      <details class="sidebar-section" id="sheets-section" open>
        <summary>Sheets <span id="sheet-count"></span></summary>
        <nav id="sheets" aria-label="Worksheets"></nav>
      </details>
      <details class="sidebar-section" id="tables-section" open>
        <summary>Tables <span id="table-count"></span><button type="button" id="table-add" aria-label="Add table" disabled>Add</button></summary>
        <nav id="tables" aria-label="Derived tables"></nav>
      </details>
    </aside>
    <div id="sidebar-divider" class="divider" role="separator" aria-label="Resize worksheet panel" aria-orientation="vertical" aria-valuemin="180" aria-valuemax="600" aria-valuenow="280" tabindex="0"></div>
    <section id="sheet-panel" aria-label="Worksheet data">
      <div id="sheet-heading"><strong id="sheet-name">Select a sheet</strong><span id="selection"></span><span id="dimensions"></span></div>
      <div id="header-options">
        <label><input type="checkbox" id="use-column-names"> First row as column names</label>
        <label><input type="checkbox" id="use-row-labels"> First column as row names</label>
      </div>
      <p id="error" role="alert" hidden></p>
      <div id="grid" role="grid" aria-label="Worksheet values" tabindex="0">
        <table><thead id="grid-head"></thead><tbody id="grid-body"></tbody></table>
      </div>
      <div id="steps-divider" class="divider horizontal" role="separator" aria-label="Resize SQL panel" aria-orientation="horizontal" aria-valuemin="80" aria-valuemax="800" aria-valuenow="220" tabindex="0"></div>
      <section id="processing" aria-label="Table SQL">
      <div class="sql-toolbar">
        <h2 id="processing-title">SQL</h2>
        <span id="pipeline-status" role="status" aria-live="polite"></span>
        <div id="sql-actions" hidden>
          <button type="button" id="sql-help-toggle" aria-expanded="false" aria-controls="sql-help" title="Show the syntax and examples">Syntax</button>
          <button type="button" id="pipeline-run" class="primary" title="Run the SQL (Ctrl+Enter)">▶ Run</button>
        </div>
      </div>
      <p id="processing-empty" class="processing-hint">Select a derived table to edit its SQL.</p>
      <div id="processing-body" hidden>
      <fieldset id="pipeline-controls" disabled>
      <div class="sql-field">
        <textarea id="pipeline-sql" rows="4" spellcheck="false" placeholder="name = SELECT * FROM @…;" title="Type @ for tables, variables, functions and columns, name. for columns, Ctrl+Enter to run." aria-label="SQL" aria-autocomplete="list" aria-controls="sql-completion" aria-expanded="false"></textarea>
        <div id="sql-completion" role="listbox" aria-label="Suggestions" hidden></div>
      </div>
      <p id="sql-error" role="alert" hidden></p>
      <p id="pipeline-error" role="alert" hidden></p>
      </fieldset>
      <aside id="sql-help" aria-label="SQL syntax" hidden>
        <section>
          <h3>Statements</h3>
          <p><code>name = query;</code> one per statement, separated by <code>;</code>. Later statements can use earlier names; the table is the result of the last one.</p>
          <pre>big = SELECT * FROM sales WHERE Units &gt; 10;
result = SELECT Product, sum(Units) AS units FROM big GROUP BY Product</pre>
          <button type="button" data-insert="big = SELECT * FROM sales WHERE Units &gt; 10;&#10;result = SELECT Product, sum(Units) AS units FROM big GROUP BY Product">Insert</button>
        </section>
        <section>
          <h3>PIVOT</h3>
          <p><code>PIVOT(source, index, columns, values[, aggregate])</code> makes one column per distinct value of <em>columns</em>. <em>index</em> is a column, a list <code>(a, b)</code> or <code>()</code>. <em>aggregate</em>: <code>sum</code> (default), <code>avg</code>, <code>count</code>, <code>min</code>, <code>max</code>.</p>
          <pre>by_region = PIVOT(sales, Product, Region, Units, sum)</pre>
          <button type="button" data-insert="by_region = PIVOT(sales, Product, Region, Units, sum)">Insert</button>
        </section>
        <section>
          <h3>ADD_COLUMN</h3>
          <p><code>ADD_COLUMN(source, new_column, formula)</code> adds a column computed for each row, or replaces it if it exists. The formula is a SQL expression over the source columns.</p>
          <pre>priced = ADD_COLUMN(sales, revenue, Units * Price)</pre>
          <button type="button" data-insert="priced = ADD_COLUMN(sales, revenue, Units * Price)">Insert</button>
        </section>
        <section>
          <h3>Names and completion</h3>
          <p>Names with spaces or symbols go in double quotes: <code>"My sheet"."Unit price"</code>; text values in single quotes: <code>'Pen'</code>. Type <code>@</code> to list tables, sheets, variables, functions and columns, and <code>name.</code> to list the columns of a table or variable. Queries are SQLite <code>SELECT</code> statements.</p>
        </section>
      </aside>
      </div>
      </section>
    </section>
  </main>
  <div id="context-menu" role="menu" hidden>
    <button type="button" role="menuitem" data-action="remove-table" hidden>Remove</button>
    <button type="button" role="menuitem" data-action="edit-cell">Edit cell…</button>
    <button type="button" role="menuitem" data-action="copy">Copy</button>
    <button type="button" role="menuitem" data-action="copy-md">Copy as Markdown</button>
    <button type="button" role="menuitem" data-action="csv">Export selection as CSV…</button>
    <button type="button" role="menuitem" data-action="xlsx">Export selection as Excel…</button>
    <button type="button" role="menuitem" data-action="md">Export selection as Markdown…</button>
    <hr>
    <div data-action="format-menu">
      <button type="button" id="number-format-button" role="menuitem" data-action="format-menu" aria-haspopup="menu" aria-expanded="false">Number format ▸</button>
      <div id="number-format-menu" role="menu" aria-label="Number format" hidden>
        <button type="button" role="menuitemradio" aria-checked="false" data-action="number-format" data-format="general">General</button>
        <button type="button" role="menuitemradio" aria-checked="false" data-action="number-format" data-format="integer">Number (0 decimals)</button>
        <button type="button" role="menuitemradio" aria-checked="false" data-action="number-format" data-format="decimal2">Number (2 decimals)</button>
        <button type="button" role="menuitemradio" aria-checked="false" data-action="number-format" data-format="decimal4">Number (4 decimals)</button>
        <button type="button" role="menuitemradio" aria-checked="false" data-action="number-format" data-format="scientific">Scientific (2 decimals)</button>
        <button type="button" role="menuitemradio" aria-checked="false" data-action="number-format" data-format="percent">Percent (2 decimals)</button>
      </div>
    </div>
    <button type="button" role="menuitem" data-action="sort-asc">Sort ascending by selected columns</button>
    <button type="button" role="menuitem" data-action="sort-desc">Sort descending by selected columns</button>
    <button type="button" role="menuitem" data-action="sort-clear">Clear sort</button>
    <hr>
    <button type="button" role="menuitem" data-action="histogram">Histogram</button>
    <button type="button" role="menuitem" data-action="correlation">Correlation matrix</button>
  </div>
  <div id="analysis" role="dialog" aria-modal="true" aria-labelledby="analysis-title" hidden>
    <div id="analysis-panel">
      <div id="analysis-heading"><strong id="analysis-title"></strong><button type="button" id="analysis-close" aria-label="Close">×</button></div>
      <div id="analysis-content"></div>
    </div>
  </div>
  <script nonce="${nonce}" src="${webview.asWebviewUri(processingUri)}"></script>
  <script nonce="${nonce}" src="${webview.asWebviewUri(numberFormatUri)}"></script>
  <script nonce="${nonce}" src="${webview.asWebviewUri(sqlEditorUri)}"></script>
  <script nonce="${nonce}" src="${webview.asWebviewUri(scriptUri)}"></script>
</body>
</html>`;
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ExcelEditorProvider(
    context.extensionUri,
    new PipelineStore(context.workspaceState),
  );
  const options = { webviewOptions: { retainContextWhenHidden: true } };
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(viewType, provider, options),
    vscode.window.registerCustomEditorProvider(csvViewType, provider, options),
    vscode.window.registerCustomEditorProvider(jsonViewType, provider, options),
    vscode.commands.registerCommand(
      "excelSheetViewer.open",
      async (uri?: vscode.Uri) => {
        if (
          !(uri instanceof vscode.Uri) ||
          !supportedExtensions.includes(extension(uri))
        ) {
          await vscode.window.showErrorMessage(
            "Select an .xlsx, .csv or .json file in the Explorer.",
          );
          return;
        }
        try {
          await vscode.commands.executeCommand(
            "vscode.openWith",
            uri,
            isCsv(uri)
              ? csvViewType
              : extension(uri) === ".json"
                ? jsonViewType
                : viewType,
          );
        } catch (error) {
          await vscode.window.showErrorMessage(
            error instanceof Error ? error.message : String(error),
          );
        }
      },
    ),
  );
}

export function deactivate(): void {}
