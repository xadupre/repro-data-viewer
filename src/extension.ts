import * as fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import ExcelJS from "exceljs";
import { computeCorrelation, computeHistograms } from "./analysis";
import { Selection, SheetView, SortKey } from "./view";
import {
  CellValue,
  Table,
  createRangeWorkbook,
  getSheetInfo,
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
  ) {}

  dispose(): void {
    this.disposeEmitter.fire();
    this.disposeEmitter.dispose();
  }
}

class ExcelEditorProvider implements vscode.CustomReadonlyEditorProvider<ExcelDocument> {
  constructor(private readonly extensionUri: vscode.Uri) {}

  async openCustomDocument(uri: vscode.Uri): Promise<ExcelDocument> {
    if (uri.scheme !== "file")
      throw new Error("Only local files are supported.");
    const stat = await fs.stat(uri.fsPath);
    let tables: Table[];
    const name = path.basename(uri.fsPath, path.extname(uri.fsPath));
    if (isCsv(uri)) {
      tables = [tableFromCsv(name, await fs.readFile(uri.fsPath, "utf8"))];
    } else if (extension(uri) === ".json") {
      tables = tablesFromJson(name, await fs.readFile(uri.fsPath, "utf8"));
    } else {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(uri.fsPath);
      tables = tablesFromWorkbook(workbook);
    }
    return new ExcelDocument(uri, tables, stat.mtimeMs, stat.size);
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
    );

    const views = new Map<string, SheetView>();
    const getView = (sheet: unknown): SheetView => {
      if (typeof sheet !== "string") throw new Error("Missing sheet.");
      let view = views.get(sheet);
      if (!view) {
        const table = document.tables.find((item) => item.name === sheet);
        if (!table) throw new Error(`Sheet ${sheet} does not exist.`);
        view = new SheetView(table);
        views.set(sheet, view);
      }
      return view;
    };
    const postView = (sheet: string, view: SheetView) =>
      panel.webview.postMessage({
        type: "view",
        sheet,
        version: view.version,
        rows: view.rowCount,
        columns: view.columnCount,
        rowOffset: view.rowOffset,
        columnOffset: view.columnOffset,
        titles: view.titles(),
        corner: view.corner(),
        sort: view.displaySort(),
      });

    panel.webview.onDidReceiveMessage(async (raw: unknown) => {
      if (!raw || typeof raw !== "object" || !("type" in raw)) return;
      const message = raw as Record<string, unknown>;
      try {
        switch (message.type) {
          case "ready":
            await panel.webview.postMessage({
              type: "workbook",
              name: path.basename(document.uri.fsPath),
              modifiedAt: document.modifiedAt,
              size: document.size,
              sheets: getSheetInfo(document.tables),
            });
            break;
          case "view": {
            const view = getView(message.sheet);
            view.configure({
              columnNames: message.columnNames === true,
              rowLabels: message.rowLabels === true,
            });
            await postView(message.sheet as string, view);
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
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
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
): string {
  const nonce = randomBytes(18).toString("base64");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource};">
  <link rel="stylesheet" href="${webview.asWebviewUri(styleUri)}">
  <title>ReproDataViewer</title>
</head>
<body>
  <header><strong>ReproDataViewer</strong><span id="filename">Loading workbook…</span></header>
  <main>
    <aside id="sidebar" aria-label="Workbook information and worksheets">
      <section class="file-info">
        <h2>File information</h2>
        <dl><dt>Name</dt><dd id="file-name">—</dd><dt>Size</dt><dd id="file-size">—</dd><dt>Modified</dt><dd id="file-date">—</dd></dl>
      </section>
      <h2>Sheets <span id="sheet-count"></span></h2>
      <nav id="sheets" aria-label="Worksheets"></nav>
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
    </section>
  </main>
  <div id="context-menu" role="menu" hidden>
    <button type="button" role="menuitem" data-action="copy">Copy</button>
    <button type="button" role="menuitem" data-action="copy-md">Copy as Markdown</button>
    <button type="button" role="menuitem" data-action="csv">Export selection as CSV…</button>
    <button type="button" role="menuitem" data-action="xlsx">Export selection as Excel…</button>
    <button type="button" role="menuitem" data-action="md">Export selection as Markdown…</button>
    <hr>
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
  <script nonce="${nonce}" src="${webview.asWebviewUri(scriptUri)}"></script>
</body>
</html>`;
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ExcelEditorProvider(context.extensionUri);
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
