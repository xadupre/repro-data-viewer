import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import { JSDOM } from "jsdom";
import { tablePipeline } from "../src/pipeline";
import { SheetView } from "../src/view";
import { tablesFromWorkbook } from "../src/workbook";

const root = path.resolve(__dirname, "../..");
const loadModule = createRequire(__filename);

test("formats selected Excel columns in the viewer without changing their values", async () => {
  const original = new ExcelJS.Workbook();
  original.addWorksheet("Sales").addRows([
    ["A", "B", "C", "Text"],
    [1.2345, 2.3456, 0.125, "3.1415"],
    [4.5678, 5.6789, 0.5, "words"],
  ]);
  original.addWorksheet("Other").addRows([
    ["A", "B", "C", "Text"],
    [7.1234, 8, 9, "other"],
  ]);
  original.addWorksheet("My Sales").addRows([["A"], [1]]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await original.xlsx.writeBuffer());
  const tables = tablesFromWorkbook(workbook);
  const views = new Map(
    tables.map((table) => {
      const view = new SheetView(table, {
        columnNames: true,
        rowLabels: false,
      });
      view.setPipeline(tablePipeline(view.processing()));
      return [table.name, view];
    }),
  );
  const entries = tables.map((table) => ({
    sheet: table.name,
    table: "$source",
    original: true,
  }));
  const source = fs.readFileSync(path.join(root, "src/extension.ts"), "utf8");
  const body = source.match(/<body>[\s\S]*?<\/body>/)?.[0];
  assert.ok(body);
  assert.match(body, /<img id="app-logo"[^>]+alt="">/);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ) as { icon: string };
  assert.equal(manifest.icon, "media/icon.png");
  assert.ok(fs.existsSync(path.join(root, manifest.icon)));
  const dom = new JSDOM(body, { runScripts: "outside-only" });
  const { window } = dom;
  const { document } = window;
  const messages: Record<string, unknown>[] = [];
  const frames: FrameRequestCallback[] = [];
  Object.assign(window, {
    acquireVsCodeApi: () => ({
      postMessage: (message: Record<string, unknown>) => messages.push(message),
    }),
    structuredClone,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    },
  });
  const grid = document.getElementById("grid")!;
  Object.defineProperties(grid, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 400 },
  });
  for (const file of [
    "processing.js",
    "number-format.js",
    "sql-editor.js",
    "app.js",
  ])
    window.eval(fs.readFileSync(path.join(root, "media", file), "utf8"));
  const flush = () => {
    while (frames.length) frames.shift()!(0);
  };
  const send = (data: unknown) =>
    window.dispatchEvent(new window.MessageEvent("message", { data }));
  const showView = (sheet: string) => {
    const view = views.get(sheet)!;
    send({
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
      tables: entries,
      activeTable: "$source",
      filtered: view.isFiltered(),
      pivoted: view.isPivoted(),
      stepPreviews: view.stepPreviews(),
      sourceColumns: view.sourceTitles(),
    });
    const request = [...messages]
      .reverse()
      .find((message) => message.type === "rows")!;
    send({
      type: "rows",
      requestId: request.requestId,
      sheet,
      version: view.version,
      ...view.block(0, view.rowCount, 0, view.columnCount),
    });
    flush();
  };
  const mouse = (element: EventTarget, type: string, options = {}) =>
    element.dispatchEvent(
      new window.MouseEvent(type, { bubbles: true, ...options }),
    );
  const header = (column: number) =>
    document.querySelector(`th[data-col-header="${column}"]`)!;
  const value = (row: number, column: number) =>
    document.querySelector(`td[data-row="${row}"][data-col="${column}"]`)!
      .textContent;
  const selectFormat = (name: string) => {
    (
      document.getElementById("number-format-button") as HTMLButtonElement
    ).click();
    assert.equal(document.getElementById("number-format-menu")!.hidden, false);
    (
      document.querySelector(
        `#number-format-menu button[data-format="${name}"]`,
      ) as HTMLButtonElement
    ).click();
    flush();
  };

  send({
    type: "workbook",
    name: "test.xlsx",
    size: 100,
    modifiedAt: 0,
    sheets: tables.map((table) => ({
      name: table.name,
      rows: table.rows.length,
      columns: table.columnCount,
    })),
    tables: entries,
  });
  showView("Sales");
  assert.equal(value(0, 0), "1.2345");
  mouse(header(0), "mousedown", { button: 0 });
  mouse(document, "mouseup");
  mouse(header(2), "mousedown", { button: 0, ctrlKey: true });
  mouse(document, "mouseup");
  mouse(header(2), "contextmenu", { button: 2 });
  selectFormat("decimal2");
  const decimal2 = new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  assert.equal(value(0, 0), decimal2.format(1.2345));
  assert.equal(value(0, 1), "2.3456");
  assert.equal(value(0, 2), decimal2.format(0.125));
  assert.equal(value(0, 3), "3.1415");
  assert.deepEqual(tables[0]!.rows[1], [1.2345, 2.3456, 0.125, "3.1415"]);

  mouse(header(2), "contextmenu", { button: 2 });
  (document.querySelector('[data-action="copy"]') as HTMLButtonElement).click();
  const copy = messages[messages.length - 1]!;
  assert.equal(copy.type, "copy");
  assert.deepEqual(JSON.parse(JSON.stringify(copy.selection)), {
    rows: [[0, 1]],
    columns: [
      [0, 0],
      [2, 2],
    ],
  });
  assert.deepEqual(
    views
      .get("Sales")!
      .values(copy.selection as Parameters<SheetView["values"]>[0]),
    [
      [1.2345, 0.125],
      [4.5678, 0.5],
    ],
  );

  views.get("Sales")!.sort([{ column: 0, descending: true }]);
  showView("Sales");
  assert.equal(value(0, 0), decimal2.format(4.5678));
  assert.equal(value(0, 2), decimal2.format(0.5));

  (document.querySelector('[data-sheet="Other"]') as HTMLButtonElement).click();
  showView("Other");
  assert.equal(value(0, 0), "7.1234");
  (document.querySelector('[data-sheet="Sales"]') as HTMLButtonElement).click();
  showView("Sales");
  assert.equal(value(0, 0), decimal2.format(4.5678));

  mouse(header(0), "contextmenu", { button: 2 });
  const formatButton = document.getElementById("number-format-button")!;
  formatButton.focus();
  formatButton.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
  );
  assert.equal(document.getElementById("number-format-menu")!.hidden, false);
  assert.equal(
    document
      .querySelector('[data-format="decimal2"]')!
      .getAttribute("aria-checked"),
    "true",
  );
  document.activeElement!.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(document.getElementById("number-format-menu")!.hidden, true);
  assert.equal(document.activeElement, formatButton);
  selectFormat("general");
  assert.equal(value(0, 0), "4.5678");
  assert.equal(value(0, 2), decimal2.format(0.5));

  (
    document.querySelector('[data-sheet="My Sales"]') as HTMLButtonElement
  ).click();
  showView("My Sales");
  (document.getElementById("table-add") as HTMLButtonElement).click();
  const replay = messages[messages.length - 1]!;
  assert.equal(replay.type, "pipeline-replay");
  assert.equal(replay.result, "my_sales_result");
  const controls = document.getElementById(
    "pipeline-controls",
  ) as HTMLFieldSetElement;
  assert.equal(controls.disabled, true);
  views.get("My Sales")!.setPipeline(replay.pipeline);
  showView("My Sales");
  send({ type: "pipeline-saved", sheet: "My Sales" });
  assert.equal(controls.disabled, false);
  assert.equal(document.getElementById("pipeline-status")!.textContent, "");
  dom.window.close();
});

test("formats follow column references and remain isolated by table", () => {
  const { createColumnFormats } = loadModule(
    "../../media/number-format.js",
  ) as {
    createColumnFormats: () => {
      set: (view: FormatView, columns: number[], format: string) => void;
      get: (view: FormatView, column: number) => string;
      retain: (entries: { sheet: string; table: string }[]) => void;
    };
  };
  interface FormatView {
    sheet: string;
    activeTable: string;
    columnRefs: (number | string)[];
  }
  const formats = createColumnFormats();
  const source = { sheet: "S", activeTable: "$source", columnRefs: [1, 2, 3] };
  const result = { ...source, activeTable: "Result" };
  formats.set(source, [0, 2], "decimal4");
  assert.equal(formats.get(result, 0), "general");
  const projected = { ...source, columnRefs: [3, 2, 1] };
  assert.equal(formats.get(projected, 0), "decimal4");
  assert.equal(formats.get(projected, 1), "general");
  assert.equal(formats.get(projected, 2), "decimal4");
  formats.set(projected, [2], "general");
  assert.equal(formats.get(source, 0), "general");
  formats.retain([{ sheet: "S", table: "Result" }]);
  assert.equal(formats.get(source, 2), "general");
  assert.throws(() => formats.set(source, [0], "invalid"), /Unsupported/);
});

test("number formats handle values, percent and scientific notation", () => {
  const { formatCell } = loadModule("../../media/number-format.js") as {
    formatCell: (value: string | number | boolean, format: string) => string;
  };
  assert.equal(
    formatCell(0.125, "percent"),
    new Intl.NumberFormat(undefined, {
      style: "percent",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(0.125),
  );
  assert.equal(
    formatCell(1234.5, "scientific"),
    new Intl.NumberFormat(undefined, {
      notation: "scientific",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(1234.5),
  );
  assert.equal(formatCell("123.45", "decimal2"), "123.45");
  assert.equal(formatCell(true, "decimal2"), "true");
  assert.equal(formatCell(1.2345, "general"), "1.2345");
});
