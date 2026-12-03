(() => {
  const vscode = acquireVsCodeApi();
  const rowHeight = 28;
  const columnWidth = 120;
  // Browsers cannot scroll elements much taller than this; beyond it the
  // scroll position is mapped proportionally to rows.
  const maxScrollHeight = 10_000_000;
  const rowMargin = 60;
  const columnMargin = 8;
  const maxSortKeys = 32;
  const sidebar = document.getElementById("sidebar");
  const divider = document.getElementById("sidebar-divider");
  const sheetsElement = document.getElementById("sheets");
  const tablesElement = document.getElementById("tables");
  const grid = document.getElementById("grid");
  const table = grid.querySelector("table");
  const head = document.getElementById("grid-head");
  const body = document.getElementById("grid-body");
  const error = document.getElementById("error");
  const selectionLabel = document.getElementById("selection");
  const contextMenu = document.getElementById("context-menu");
  const formatMenu = document.getElementById("number-format-menu");
  const formatButton = document.getElementById("number-format-button");
  const columnFormats = window.numberFormatting.createColumnFormats();
  let contextTable;
  let contextCell;
  let contextReturnTarget = grid;
  const useColumnNames = document.getElementById("use-column-names");
  const useRowLabels = document.getElementById("use-row-labels");
  const processing = window.createProcessingEditor(
    (message) => vscode.postMessage(message),
    (headers) => {
      useColumnNames.checked = view?.pivoted ? true : headers.columnNames;
      useRowLabels.checked = view?.pivoted ? false : headers.rowLabels;
    },
  );
  const sqlEditor = window.createSqlEditor(
    document.getElementById("pipeline-sql"),
    document.getElementById("sql-completion"),
    document.getElementById("sql-error"),
    (sql) =>
      selectedTable &&
      selectedTable !== "$source" &&
      vscode.postMessage({
        type: "sql-describe",
        sheet: selectedSheet,
        table: selectedTable,
        sql,
      }),
  );
  const sqlHelp = document.getElementById("sql-help");
  const sqlHelpToggle = document.getElementById("sql-help-toggle");
  sqlHelpToggle.addEventListener("click", () => {
    sqlHelp.hidden = !sqlHelp.hidden;
    sqlHelpToggle.setAttribute("aria-expanded", String(!sqlHelp.hidden));
  });
  sqlHelp.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-insert]");
    if (button && !document.getElementById("pipeline-controls").disabled)
      sqlEditor.insert(button.dataset.insert);
  });
  const sheets = new Map();
  let selectedSheet;
  let selectedTable = "$source";
  let navigation = 0;
  let tables = [];
  /** Last "view" message for the selected sheet, in display coordinates. */
  let view;
  /** Last block of values received for the current view. */
  let block;
  let requestId = 0;
  let pendingRequest = 0;
  let frame = 0;
  /** Selected ranges: {kind, anchor: {row, col}, focus: {row, col}}. */
  let ranges = [];
  let dragging = false;
  let analysisLabel = "";

  function displaySize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = -1;
    do {
      value /= 1024;
      unit += 1;
    } while (value >= 1024 && unit < units.length - 1);
    return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
  }

  function showError(text) {
    error.textContent = text;
    error.hidden = !text;
  }

  // Geometry of the virtualized grid.
  function headerWidth() {
    return view && view.columnOffset ? 140 : 52;
  }

  function scaled() {
    return view.rows * rowHeight > maxScrollHeight;
  }

  function scrollHeight() {
    return Math.min(view.rows * rowHeight, maxScrollHeight);
  }

  function bodyHeight() {
    return Math.max(rowHeight, grid.clientHeight - rowHeight);
  }

  function visibleRowCount() {
    return Math.ceil(bodyHeight() / rowHeight) + 1;
  }

  function firstVisibleRow() {
    if (view.rows === 0) return 0;
    if (!scaled())
      return Math.min(view.rows - 1, Math.floor(grid.scrollTop / rowHeight));
    const range = scrollHeight() - bodyHeight();
    const ratio = range > 0 ? Math.min(1, grid.scrollTop / range) : 0;
    return Math.floor(ratio * Math.max(0, view.rows - visibleRowCount() + 1));
  }

  function visibleColumnCount() {
    return (
      Math.ceil(Math.max(0, grid.clientWidth - headerWidth()) / columnWidth) + 1
    );
  }

  function firstVisibleColumn() {
    if (view.columns === 0) return 0;
    return Math.min(
      view.columns - 1,
      Math.floor(grid.scrollLeft / columnWidth),
    );
  }

  function scheduleRender() {
    if (frame) return;
    frame = requestAnimationFrame(render);
  }

  function blockContains(startRow, endRow, startColumn, endColumn) {
    return (
      !!block &&
      startRow >= block.startRow &&
      endRow <= block.startRow + block.rows.length &&
      startColumn >= block.startColumn &&
      endColumn <= block.startColumn + block.columnCount
    );
  }

  function requestBlock(startRow, endRow, startColumn, endColumn) {
    if (endRow <= startRow || endColumn <= startColumn) return;
    if (blockContains(startRow, endRow, startColumn, endColumn)) return;
    if (pendingRequest) return;
    requestId += 1;
    pendingRequest = requestId;
    const firstRow = Math.max(0, startRow - rowMargin);
    const firstColumn = Math.max(0, startColumn - columnMargin);
    vscode.postMessage({
      type: "rows",
      requestId,
      sheet: selectedSheet,
      version: view.version,
      startRow: firstRow,
      rowCount: endRow + rowMargin - firstRow,
      startColumn: firstColumn,
      columnCount: endColumn + columnMargin - firstColumn,
    });
  }

  function receiveBlock(message) {
    if (message.requestId === pendingRequest) pendingRequest = 0;
    if (
      view &&
      message.sheet === selectedSheet &&
      message.version === view.version
    ) {
      block = message;
    }
    scheduleRender();
  }

  function spacerCell(tag, width) {
    const cell = document.createElement(tag);
    cell.className = "spacer-cell";
    cell.setAttribute("aria-hidden", "true");
    if (width !== undefined) cell.style.width = `${width}px`;
    return cell;
  }

  function spacerRow(height, span) {
    const row = document.createElement("tr");
    row.className = "spacer";
    row.setAttribute("aria-hidden", "true");
    const cell = document.createElement("td");
    cell.colSpan = span;
    cell.style.height = `${height}px`;
    row.append(cell);
    return row;
  }

  function columnHeader(index) {
    const title = view.titles[index];
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.dataset.colHeader = String(index);
    cell.textContent = title.name || title.letter;
    cell.title = title.name
      ? `${title.name} (column ${title.letter})`
      : `Column ${title.letter}`;
    const sortIndex = view.sort.findIndex((key) => key.column === index);
    if (sortIndex >= 0) {
      const key = view.sort[sortIndex];
      const indicator = document.createElement("span");
      indicator.className = "sort-indicator";
      indicator.textContent =
        (key.descending ? "▼" : "▲") +
        (view.sort.length > 1 ? String(sortIndex + 1) : "");
      cell.prepend(indicator);
      cell.title += key.descending
        ? ", sorted descending"
        : ", sorted ascending";
    }
    if (isColumnSelected(index)) cell.classList.add("selected");
    return cell;
  }

  function render() {
    frame = 0;
    if (!view) return;
    const firstRow = firstVisibleRow();
    const endRow = Math.min(view.rows, firstRow + visibleRowCount());
    const firstColumn = firstVisibleColumn();
    const endColumn = Math.min(
      view.columns,
      firstColumn + visibleColumnCount(),
    );
    requestBlock(firstRow, endRow, firstColumn, endColumn);

    const leftWidth = firstColumn * columnWidth;
    const rightWidth = (view.columns - endColumn) * columnWidth;
    table.style.width = `${headerWidth() + view.columns * columnWidth}px`;
    const columns = document.createElement("colgroup");
    const widths = [headerWidth(), leftWidth];
    for (let column = firstColumn; column < endColumn; column += 1)
      widths.push(columnWidth);
    widths.push(rightWidth);
    widths.forEach((width) => {
      const col = document.createElement("col");
      col.style.width = `${width}px`;
      columns.append(col);
    });
    table.querySelector("colgroup")?.remove();
    table.prepend(columns);

    const headerRow = document.createElement("tr");
    const corner = document.createElement("th");
    corner.scope = "col";
    corner.dataset.all = "";
    corner.textContent = view.corner || "#";
    corner.title = "Select all";
    headerRow.append(corner, spacerCell("th"));
    for (let column = firstColumn; column < endColumn; column += 1)
      headerRow.append(columnHeader(column));
    headerRow.append(spacerCell("th"));
    head.replaceChildren(headerRow);

    const span = endColumn - firstColumn + 3;
    const top = scaled() ? grid.scrollTop : firstRow * rowHeight;
    const fragment = document.createDocumentFragment();
    fragment.append(spacerRow(top, span));
    for (let row = firstRow; row < endRow; row += 1) {
      const offset = block ? row - block.startRow : -1;
      const values =
        block && offset >= 0 && offset < block.rows.length
          ? block.rows[offset]
          : undefined;
      const tr = document.createElement("tr");
      const rowHeader = document.createElement("th");
      rowHeader.scope = "row";
      rowHeader.dataset.rowHeader = String(row);
      if (isRowSelected(row)) rowHeader.classList.add("selected");
      if (values) {
        const sheetRow = block.sheetRows[offset] + 1;
        const label = block.labels ? block.labels[offset] : null;
        if (label === null || label === undefined || label === "") {
          rowHeader.textContent = String(sheetRow);
        } else {
          rowHeader.textContent = String(label);
          rowHeader.title = `${label} (row ${sheetRow})`;
        }
      }
      tr.append(rowHeader, spacerCell("td"));
      for (let column = firstColumn; column < endColumn; column += 1) {
        const cell = document.createElement("td");
        cell.dataset.row = String(row);
        cell.dataset.col = String(column);
        if (isSelected(row, column)) cell.classList.add("selected");
        const value = values ? values[column - block.startColumn] : undefined;
        if (value === undefined) cell.classList.add("loading");
        else if (value !== null)
          cell.textContent = window.numberFormatting.formatCell(
            value,
            columnFormats.get(view, column),
          );
        tr.append(cell);
      }
      tr.append(spacerCell("td"));
      fragment.append(tr);
    }
    const renderedHeight = (endRow - firstRow) * rowHeight;
    fragment.append(
      spacerRow(Math.max(0, scrollHeight() - top - renderedHeight), span),
    );
    body.replaceChildren(fragment);
  }

  function describeView() {
    const dimensions = `${view.rows.toLocaleString()} rows × ${view.columns.toLocaleString()} columns`;
    if (view.sort.length === 0) return dimensions;
    const keys = view.sort.map((key) => {
      const title = view.titles[key.column];
      return `${title.name || title.letter} ${key.descending ? "▼" : "▲"}`;
    });
    return `${dimensions} · sorted by ${keys.join(", ")}`;
  }

  function receiveView(message) {
    tables = message.tables;
    if (message.navigation !== undefined && message.navigation !== navigation)
      return;
    columnFormats.retain(tables);
    processing.receiveView(message);
    if (message.sheet !== selectedSheet) return;
    if (
      !tables.some(
        (entry) =>
          entry.sheet === message.sheet && entry.table === message.activeTable,
      )
    ) {
      selectedTable = undefined;
      updateTables(tables);
      return;
    }
    const keepSelection =
      !!view &&
      view.sheet === message.sheet &&
      view.activeTable === message.activeTable &&
      view.rows === message.rows &&
      view.columns === message.columns &&
      view.rowOffset === message.rowOffset &&
      view.columnOffset === message.columnOffset;
    const keepProcessing =
      !!view &&
      JSON.stringify(view.pipeline) === JSON.stringify(message.pipeline);
    view = message;
    selectedTable = message.activeTable;
    renderTables();
    const sheet = sheets.get(selectedSheet);
    if (message.pivoted) {
      useColumnNames.checked = true;
      useRowLabels.checked = false;
    } else {
      useColumnNames.checked = message.pipeline.headers.columnNames;
      useRowLabels.checked = message.pipeline.headers.rowLabels;
    }
    useColumnNames.disabled = message.pivoted || sheet.rows < 2;
    useRowLabels.disabled = message.pivoted || sheet.columns < 2;
    block = undefined;
    pendingRequest = 0;
    if (!keepSelection || !keepProcessing) {
      ranges = [];
      grid.scrollTop = 0;
      grid.scrollLeft = 0;
    }
    showError("");
    grid.classList.toggle("row-labels", view.columnOffset > 0);
    document.getElementById("dimensions").textContent = describeView();
    updateSelectionLabel();
    render();
  }

  function renderTables() {
    sheetsElement.replaceChildren();
    tablesElement.replaceChildren();
    document.getElementById("sheet-count").textContent = String(
      tables.filter((entry) => entry.original).length,
    );
    document.getElementById("table-count").textContent = String(
      tables.filter((entry) => !entry.original).length,
    );
    document.getElementById("workbook-save").disabled = tables.length === 0;
    for (const entry of tables) {
      const name = entry.original ? entry.sheet : entry.table;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sheet-button";
      button.dataset.sheet = entry.sheet;
      button.dataset.table = entry.table;
      const title = document.createElement("span");
      title.textContent = name;
      const origin = document.createElement("small");
      origin.className = "table-origin";
      origin.textContent = entry.original
        ? "Original file"
        : `Derived · ${entry.sheet}`;
      button.append(title, origin);
      const info = sheets.get(entry.sheet);
      button.title = entry.original
        ? `${info.rows.toLocaleString()} rows × ${info.columns.toLocaleString()} columns · Original file`
        : `Derived from ${entry.sheet}`;
      button.setAttribute(
        "aria-current",
        entry.sheet === selectedSheet && entry.table === selectedTable
          ? "true"
          : "false",
      );
      button.addEventListener("click", () => {
        selectSheet(entry.sheet, entry.table);
      });
      (entry.original ? sheetsElement : tablesElement).append(button);
    }
    document.getElementById("sheet-name").textContent =
      selectedSheet === undefined
        ? "No tables"
        : selectedTable === "$source"
          ? selectedSheet
          : `${selectedSheet} / ${selectedTable}`;
  }

  function requestView() {
    const sheet = sheets.get(selectedSheet);
    if (!sheet) return;
    vscode.postMessage({
      type: "view",
      sheet: selectedSheet,
      table: selectedTable,
      navigation,
    });
  }

  function selectSheet(name, table = "$source") {
    selectedSheet = name;
    selectedTable = table;
    navigation++;
    processing.selectSheet(name, table);
    view = undefined;
    block = undefined;
    pendingRequest = 0;
    ranges = [];
    updateSelectionLabel();
    renderTables();
    const info = sheets.get(name);
    useColumnNames.disabled = info.rows < 2;
    useRowLabels.disabled = info.columns < 2;
    document.getElementById("dimensions").textContent = "Loading…";
    head.replaceChildren();
    body.replaceChildren();
    requestView();
  }

  function renderWorkbook(workbook) {
    document.getElementById("filename").textContent = workbook.name;
    document.getElementById("file-name").textContent = workbook.name;
    document.getElementById("file-size").textContent = displaySize(
      workbook.size,
    );
    document.getElementById("file-date").textContent = new Date(
      workbook.modifiedAt,
    ).toLocaleString();
    tables = workbook.tables;
    workbook.sheets.forEach((sheet) => {
      sheets.set(sheet.name, {
        ...sheet,
      });
    });
    if (tables.length > 0) selectSheet(tables[0].sheet, tables[0].table);
    else renderTables();
  }

  function updateTables(entries) {
    tables = entries;
    columnFormats.retain(entries);
    if (
      tables.some(
        (entry) =>
          entry.sheet === selectedSheet && entry.table === selectedTable,
      )
    ) {
      renderTables();
      return;
    }
    if (tables.length) {
      selectSheet(tables[0].sheet, tables[0].table);
      return;
    }
    selectedSheet = undefined;
    selectedTable = undefined;
    navigation++;
    view = undefined;
    block = undefined;
    pendingRequest = 0;
    ranges = [];
    processing.selectSheet(undefined, undefined);
    head.replaceChildren();
    body.replaceChildren();
    useColumnNames.disabled = true;
    useRowLabels.disabled = true;
    document.getElementById("dimensions").textContent = "";
    updateSelectionLabel();
    renderTables();
  }

  document.getElementById("workbook-save").addEventListener("click", () => {
    vscode.postMessage({ type: "save-workbook" });
  });

  document.getElementById("table-add").addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    document.getElementById("tables-section").open = true;
    processing.createTable(selectedTable);
  });

  function setupStepsResize() {
    const handle = document.getElementById("steps-divider");
    const panel = document.getElementById("processing");
    const resize = (height) => {
      const limit = Math.max(80, grid.parentElement.clientHeight - 120);
      const value = Math.round(Math.min(limit, 800, Math.max(80, height)));
      panel.style.height = `${value}px`;
      handle.setAttribute("aria-valuenow", String(value));
      scheduleRender();
    };
    let startY;
    let startHeight;
    const move = (event) => resize(startHeight - (event.clientY - startY));
    const finish = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
    };
    handle.addEventListener("pointerdown", (event) => {
      startY = event.clientY;
      startHeight = panel.getBoundingClientRect().height;
      handle.setPointerCapture(event.pointerId);
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", finish);
    });
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      resize(
        panel.getBoundingClientRect().height +
          (event.key === "ArrowUp" ? 10 : -10),
      );
    });
  }

  function setupResize() {
    let startX;
    let startWidth;
    const move = (event) => {
      const width = Math.min(
        600,
        Math.max(180, startWidth + event.clientX - startX),
      );
      sidebar.style.width = `${width}px`;
      divider.setAttribute("aria-valuenow", String(Math.round(width)));
      scheduleRender();
    };
    const finish = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
    };
    divider.addEventListener("pointerdown", (event) => {
      startX = event.clientX;
      startWidth = sidebar.getBoundingClientRect().width;
      divider.setPointerCapture(event.pointerId);
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", finish);
    });
    divider.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const direction = event.key === "ArrowRight" ? 10 : -10;
      const width = Math.min(
        600,
        Math.max(180, sidebar.getBoundingClientRect().width + direction),
      );
      sidebar.style.width = `${width}px`;
      divider.setAttribute("aria-valuenow", String(width));
      scheduleRender();
    });
  }

  // Selection: a list of rectangles; Ctrl+click adds one, Shift extends the last.
  function bounds(range) {
    return {
      startRow: Math.min(range.anchor.row, range.focus.row),
      endRow: Math.max(range.anchor.row, range.focus.row),
      startColumn: Math.min(range.anchor.col, range.focus.col),
      endColumn: Math.max(range.anchor.col, range.focus.col),
    };
  }

  function isSelected(row, col) {
    return ranges.some((range) => {
      const box = bounds(range);
      return (
        row >= box.startRow &&
        row <= box.endRow &&
        col >= box.startColumn &&
        col <= box.endColumn
      );
    });
  }

  function isRowSelected(row) {
    return ranges.some((range) => {
      const box = bounds(range);
      return row >= box.startRow && row <= box.endRow;
    });
  }

  function isColumnSelected(col) {
    return ranges.some((range) => {
      const box = bounds(range);
      return col >= box.startColumn && col <= box.endColumn;
    });
  }

  /** Converts the ranges to row and column intervals understood by the extension. */
  function resolveSelection() {
    if (ranges.length === 0) return undefined;
    const boxes = ranges.map(bounds);
    const first = boxes[0];
    if (
      boxes.every(
        (box) => box.startRow === first.startRow && box.endRow === first.endRow,
      )
    )
      return {
        rows: [[first.startRow, first.endRow]],
        columns: boxes.map((box) => [box.startColumn, box.endColumn]),
      };
    if (
      boxes.every(
        (box) =>
          box.startColumn === first.startColumn &&
          box.endColumn === first.endColumn,
      )
    )
      return {
        rows: boxes.map((box) => [box.startRow, box.endRow]),
        columns: [[first.startColumn, first.endColumn]],
      };
    return {
      error:
        "Multiple selections must cover the same rows or the same columns.",
    };
  }

  function expandIntervals(intervals) {
    const result = [];
    const seen = new Set();
    for (const [start, end] of intervals)
      for (let index = start; index <= end; index += 1)
        if (!seen.has(index)) {
          seen.add(index);
          result.push(index);
        }
    return result;
  }

  function countIntervals(intervals) {
    const sorted = intervals.map(([start, end]) => [start, end]);
    sorted.sort((a, b) => a[0] - b[0]);
    let count = 0;
    let last = -1;
    for (const [start, end] of sorted) {
      if (end <= last) continue;
      count += end - Math.max(start, last + 1) + 1;
      last = end;
    }
    return count;
  }

  function cellReference(row, col) {
    return `${view.titles[col].letter}${row + view.rowOffset + 1}`;
  }

  function selectionText() {
    if (!view || ranges.length === 0) return "";
    const selection = resolveSelection();
    if (selection.error) return `${ranges.length} ranges (not aligned)`;
    const rows = countIntervals(selection.rows);
    const columns = countIntervals(selection.columns);
    const size = `${rows.toLocaleString()} × ${columns.toLocaleString()}`;
    if (ranges.length > 1) return `${ranges.length} ranges (${size})`;
    const box = bounds(ranges[0]);
    if (view.sort.length > 0) return `${size} (sorted rows)`;
    if (view.pivoted) return `${size} (pivot rows)`;
    if (view.filtered) return `${size} (filtered rows)`;
    const start = cellReference(box.startRow, box.startColumn);
    const end = cellReference(box.endRow, box.endColumn);
    return start === end ? start : `${start}:${end} (${size})`;
  }

  function updateSelectionLabel() {
    selectionLabel.textContent = selectionText();
  }

  function paintSelection() {
    body.querySelectorAll("td[data-row]").forEach((cell) => {
      cell.classList.toggle(
        "selected",
        isSelected(Number(cell.dataset.row), Number(cell.dataset.col)),
      );
    });
    grid.querySelectorAll("th[data-row-header]").forEach((header) => {
      header.classList.toggle(
        "selected",
        isRowSelected(Number(header.dataset.rowHeader)),
      );
    });
    grid.querySelectorAll("th[data-col-header]").forEach((header) => {
      header.classList.toggle(
        "selected",
        isColumnSelected(Number(header.dataset.colHeader)),
      );
    });
    updateSelectionLabel();
  }

  function targetFromEvent(event) {
    const element = event.target instanceof Element ? event.target : null;
    const item = element?.closest(
      "td[data-row], th[data-row-header], th[data-col-header], th[data-all]",
    );
    if (!item || !grid.contains(item)) return undefined;
    if (item.dataset.rowHeader !== undefined)
      return { kind: "row", row: Number(item.dataset.rowHeader) };
    if (item.dataset.colHeader !== undefined)
      return { kind: "column", col: Number(item.dataset.colHeader) };
    if (item.dataset.all !== undefined) return { kind: "all" };
    return {
      kind: "cell",
      row: Number(item.dataset.row),
      col: Number(item.dataset.col),
    };
  }

  function rangeFor(target, anchor) {
    const lastRow = view.rows - 1;
    const lastCol = view.columns - 1;
    if (target.kind === "all")
      return {
        kind: "all",
        anchor: { row: 0, col: 0 },
        focus: { row: lastRow, col: lastCol },
      };
    if (target.kind === "row")
      return {
        kind: "row",
        anchor: { row: anchor ? anchor.row : target.row, col: 0 },
        focus: { row: target.row, col: lastCol },
      };
    if (target.kind === "column")
      return {
        kind: "column",
        anchor: { row: 0, col: anchor ? anchor.col : target.col },
        focus: { row: lastRow, col: target.col },
      };
    return {
      kind: "cell",
      anchor: anchor
        ? { row: anchor.row, col: anchor.col }
        : { row: target.row, col: target.col },
      focus: { row: target.row, col: target.col },
    };
  }

  function sameBounds(a, b) {
    const x = bounds(a);
    const y = bounds(b);
    return (
      x.startRow === y.startRow &&
      x.endRow === y.endRow &&
      x.startColumn === y.startColumn &&
      x.endColumn === y.endColumn
    );
  }

  /**
   * mode is "replace", "extend" (Shift) or "add" (Ctrl). Returns true when a
   * range is being built and can be extended by dragging.
   */
  function selectTarget(target, mode) {
    if (!view || view.rows === 0 || view.columns === 0) return false;
    const current = ranges[ranges.length - 1];
    if (mode === "extend" && current) {
      ranges[ranges.length - 1] = rangeFor(target, current.anchor);
    } else if (mode === "add") {
      const range = rangeFor(target);
      const existing = ranges.findIndex((item) => sameBounds(item, range));
      if (existing >= 0 && ranges.length > 1) {
        ranges.splice(existing, 1);
        paintSelection();
        return false;
      }
      ranges.push(range);
    } else {
      ranges = [rangeFor(target)];
    }
    paintSelection();
    return true;
  }

  function dragTarget(event) {
    const target = targetFromEvent(event);
    if (!target) return undefined;
    if (dragging === "row" && target.row !== undefined)
      return { kind: "row", row: target.row };
    if (dragging === "column" && target.col !== undefined)
      return { kind: "column", col: target.col };
    if (dragging === "cell" && target.kind === "cell") return target;
    return undefined;
  }

  function isTargetSelected(target) {
    if (!view) return false;
    if (target.kind === "cell") return isSelected(target.row, target.col);
    return ranges.some((range) => {
      const box = bounds(range);
      const fullRows =
        box.startColumn === 0 && box.endColumn === view.columns - 1;
      const fullColumns = box.startRow === 0 && box.endRow === view.rows - 1;
      if (target.kind === "row")
        return (
          fullRows && target.row >= box.startRow && target.row <= box.endRow
        );
      if (target.kind === "column")
        return (
          fullColumns &&
          target.col >= box.startColumn &&
          target.col <= box.endColumn
        );
      return fullRows && fullColumns;
    });
  }

  function scrollToCell(position) {
    const height = bodyHeight();
    if (!scaled()) {
      const top = position.row * rowHeight;
      if (top < grid.scrollTop) grid.scrollTop = top;
      else if (top + rowHeight > grid.scrollTop + height)
        grid.scrollTop = top + rowHeight - height;
    } else {
      const first = firstVisibleRow();
      const count = Math.max(1, Math.floor(height / rowHeight));
      if (position.row < first || position.row >= first + count) {
        const target =
          position.row < first ? position.row : position.row - count + 1;
        const steps = Math.max(1, view.rows - visibleRowCount() + 1);
        grid.scrollTop = Math.ceil(
          (target / steps) * (scrollHeight() - height),
        );
      }
    }
    const left = position.col * columnWidth;
    const width = grid.clientWidth - headerWidth();
    if (left < grid.scrollLeft) grid.scrollLeft = left;
    else if (left + columnWidth > grid.scrollLeft + width)
      grid.scrollLeft = left + columnWidth - width;
    scheduleRender();
  }

  function setupSelection() {
    grid.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      const target = targetFromEvent(event);
      if (!target) return;
      event.preventDefault();
      grid.focus();
      const mode = event.shiftKey
        ? "extend"
        : event.ctrlKey || event.metaKey
          ? "add"
          : "replace";
      if (selectTarget(target, mode))
        dragging = target.kind === "all" ? false : target.kind;
    });
    document.addEventListener("mousemove", (event) => {
      if (!dragging) return;
      const target = dragTarget(event);
      if (target) selectTarget(target, "extend");
    });
    document.addEventListener("mouseup", () => {
      dragging = false;
    });
    grid.addEventListener("keydown", (event) => {
      if (!view) return;
      const current = ranges[ranges.length - 1];
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        selectTarget({ kind: "all" }, "replace");
        return;
      }
      if (event.key === " " && current && (event.shiftKey || event.ctrlKey)) {
        event.preventDefault();
        if (event.shiftKey && event.ctrlKey) {
          selectTarget({ kind: "all" }, "replace");
          return;
        }
        const kind = event.shiftKey ? "row" : "column";
        ranges[ranges.length - 1] = {
          kind,
          anchor:
            kind === "row"
              ? { row: current.anchor.row, col: 0 }
              : { row: 0, col: current.anchor.col },
          focus:
            kind === "row"
              ? { row: current.focus.row, col: view.columns - 1 }
              : { row: view.rows - 1, col: current.focus.col },
        };
        paintSelection();
        return;
      }
      if (event.key === "Escape") {
        ranges = [];
        paintSelection();
        return;
      }
      const moves = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
      };
      const move = moves[event.key];
      if (!move || !current) return;
      event.preventDefault();
      const next = {
        row: Math.min(view.rows - 1, Math.max(0, current.focus.row + move[0])),
        col: Math.min(
          view.columns - 1,
          Math.max(0, current.focus.col + move[1]),
        ),
      };
      if (event.shiftKey) {
        current.kind = "cell";
        current.focus = next;
      } else {
        ranges = [{ kind: "cell", anchor: next, focus: { ...next } }];
      }
      paintSelection();
      scrollToCell(next);
    });
    document.addEventListener("copy", (event) => {
      if (
        !view ||
        ranges.length === 0 ||
        !grid.contains(document.activeElement)
      )
        return;
      event.preventDefault();
      sendSelection({ type: "copy" });
    });
  }

  function sendSelection(message) {
    const selection = resolveSelection();
    if (!selection) return false;
    if (selection.error) {
      showError(selection.error);
      return false;
    }
    showError("");
    vscode.postMessage({ ...message, sheet: selectedSheet, selection });
    return true;
  }

  function sortBySelection(descending) {
    const selection = resolveSelection();
    if (!selection) return;
    if (selection.error) {
      showError(selection.error);
      return;
    }
    const columns = expandIntervals(selection.columns);
    if (columns.length > maxSortKeys) {
      showError(`Select at most ${maxSortKeys} columns to sort.`);
      return;
    }
    showError("");
    vscode.postMessage({
      type: "sort",
      sheet: selectedSheet,
      keys: columns.map((column) => ({ column, descending })),
    });
  }

  function hideContextMenu() {
    contextMenu.hidden = true;
    closeFormatMenu();
  }

  function closeFormatMenu() {
    formatMenu.hidden = true;
    formatButton.setAttribute("aria-expanded", "false");
  }

  function openFormatMenu(focus) {
    formatMenu.hidden = false;
    formatButton.setAttribute("aria-expanded", "true");
    const parent = contextMenu.getBoundingClientRect();
    const submenu = formatMenu.getBoundingClientRect();
    const left =
      parent.right + submenu.width <= window.innerWidth
        ? parent.width
        : -submenu.width;
    formatMenu.style.left = `${Math.max(-parent.left, left)}px`;
    formatMenu.style.top = `${Math.max(0, Math.min(formatButton.offsetTop, window.innerHeight - parent.top - submenu.height))}px`;
    if (focus) formatMenu.querySelector("button")?.focus();
  }

  function updateFormatMenu() {
    const columns = selectedColumns();
    formatMenu.querySelectorAll("button[data-format]").forEach((button) => {
      button.setAttribute(
        "aria-checked",
        String(
          columns.length > 0 &&
            columns.every(
              (column) =>
                columnFormats.get(view, column) === button.dataset.format,
            ),
        ),
      );
    });
  }

  function selectedColumns() {
    return expandIntervals(
      ranges.map((range) => {
        const box = bounds(range);
        return [box.startColumn, box.endColumn];
      }),
    );
  }

  function setupContextMenu() {
    const showMenu = (event, entry, returnTarget) => {
      closeFormatMenu();
      contextTable = entry;
      contextReturnTarget = returnTarget;
      for (const item of contextMenu.children)
        item.hidden = entry
          ? item.dataset.action !== "remove-table"
          : item.dataset.action === "remove-table";
      contextMenu.hidden = false;
      const { width, height } = contextMenu.getBoundingClientRect();
      contextMenu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - width))}px`;
      contextMenu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - height))}px`;
      contextMenu.querySelector("button:not([hidden]):not(:disabled)")?.focus();
    };
    const tableContextMenu = (event) => {
      const target = event.target.closest("button[data-sheet]");
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      showMenu(
        event,
        { sheet: target.dataset.sheet, table: target.dataset.table },
        target,
      );
    };
    sheetsElement.addEventListener("contextmenu", tableContextMenu);
    tablesElement.addEventListener("contextmenu", tableContextMenu);
    grid.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const target = targetFromEvent(event);
      contextCell =
        target?.kind === "cell" && view
          ? {
              sheet: selectedSheet,
              table: selectedTable,
              version: view.version,
              row: target.row,
              column: target.col,
              navigation,
            }
          : undefined;
      contextMenu.querySelector('[data-action="edit-cell"]').disabled =
        !contextCell;
      if (target && !isTargetSelected(target)) selectTarget(target, "replace");
      if (ranges.length === 0) return;
      contextMenu.querySelector('[data-action="sort-clear"]').disabled =
        !view || view.sort.length === 0;
      updateFormatMenu();
      showMenu(event, undefined, grid);
    });
    contextMenu.addEventListener("click", (event) => {
      const button =
        event.target instanceof Element
          ? event.target.closest("button[data-action]")
          : null;
      if (button === formatButton) {
        openFormatMenu(true);
        return;
      }
      hideContextMenu();
      contextReturnTarget.focus();
      if (button?.dataset.action === "remove-table" && contextTable) {
        vscode.postMessage({ type: "table-remove", ...contextTable });
        return;
      }
      if (!button || !view) return;
      const action = button.dataset.action;
      if (action === "number-format") {
        columnFormats.set(view, selectedColumns(), button.dataset.format);
        scheduleRender();
      } else if (action === "edit-cell" && contextCell)
        vscode.postMessage({ type: "cell-edit", ...contextCell });
      else if (action === "copy") sendSelection({ type: "copy" });
      else if (action === "copy-md")
        sendSelection({ type: "copy", format: "md" });
      else if (action === "sort-asc") sortBySelection(false);
      else if (action === "sort-desc") sortBySelection(true);
      else if (action === "sort-clear")
        vscode.postMessage({ type: "sort", sheet: selectedSheet, keys: [] });
      else if (action === "histogram" || action === "correlation") {
        analysisLabel = selectionText();
        if (sendSelection({ type: "analysis", kind: action }))
          showAnalysis(
            action === "histogram" ? "Histogram" : "Correlation matrix",
            "Computing…",
          );
      } else sendSelection({ type: "export", format: action });
    });
    contextMenu.addEventListener("keydown", (event) => {
      const items = [
        ...contextMenu.querySelectorAll(
          formatMenu.hidden
            ? ":scope > button:not(:disabled):not([hidden]), :scope > [data-action='format-menu']:not([hidden]) > button"
            : "#number-format-menu button",
        ),
      ];
      const index = items.indexOf(document.activeElement);
      if (event.key === "Escape") {
        if (!formatMenu.hidden) {
          closeFormatMenu();
          formatButton.focus();
        } else {
          hideContextMenu();
          contextReturnTarget.focus();
        }
      } else if (
        event.key === "ArrowRight" &&
        document.activeElement === formatButton
      ) {
        event.preventDefault();
        openFormatMenu(true);
      } else if (event.key === "ArrowLeft" && !formatMenu.hidden) {
        event.preventDefault();
        closeFormatMenu();
        formatButton.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        items[(index + step + items.length) % items.length].focus();
      }
    });
    formatButton.addEventListener("mouseenter", () => openFormatMenu(false));
    contextMenu.addEventListener("mouseover", (event) => {
      if (
        event.target instanceof Element &&
        !formatMenu.contains(event.target) &&
        event.target !== formatButton
      )
        closeFormatMenu();
    });
    document.addEventListener("mousedown", (event) => {
      if (!contextMenu.contains(event.target)) hideContextMenu();
    });
    document.addEventListener("contextmenu", (event) => {
      if (!grid.contains(event.target)) hideContextMenu();
    });
    window.addEventListener("blur", hideContextMenu);
    grid.addEventListener("scroll", hideContextMenu);
  }

  grid.addEventListener("scroll", scheduleRender);
  window.addEventListener("resize", scheduleRender);
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.sqlTables) sqlEditor.setTables(message.sqlTables);
    if (message.type === "sql-variables")
      sqlEditor.setVariables(message.sql, message.variables);
    else if (message.type === "workbook") renderWorkbook(message);
    else if (message.type === "tables") updateTables(message.tables);
    else if (message.type === "view") receiveView(message);
    else if (
      typeof message.type === "string" &&
      message.type.startsWith("pipeline-")
    )
      processing.receiveMessage(message);
    else if (message.type === "rows") receiveBlock(message);
    else if (message.type === "analysis") renderAnalysis(message);
    else if (message.type === "error") {
      if (!analysis.hidden) {
        analysisContent.replaceChildren(
          Object.assign(document.createElement("p"), {
            className: "analysis-error",
            textContent: message.message,
          }),
        );
        return;
      }
      showError(message.message);
    }
  });
  const analysis = document.getElementById("analysis");
  const analysisTitle = document.getElementById("analysis-title");
  const analysisContent = document.getElementById("analysis-content");
  const svgNamespace = "http://www.w3.org/2000/svg";
  const numberFormat = new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 4,
  });

  function formatNumber(value) {
    return value === null || value === undefined
      ? "—"
      : numberFormat.format(value);
  }

  function showAnalysis(title, text) {
    analysisTitle.textContent = title;
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    analysisContent.replaceChildren(paragraph);
    analysis.hidden = false;
    document.getElementById("analysis-close").focus();
  }

  function hideAnalysis() {
    analysis.hidden = true;
    grid.focus();
  }

  function svgElement(name, attributes) {
    const element = document.createElementNS(svgNamespace, name);
    for (const [key, value] of Object.entries(attributes))
      element.setAttribute(key, String(value));
    return element;
  }

  function renderHistogram(column) {
    const card = document.createElement("section");
    card.className = "histogram";
    const title = document.createElement("h3");
    title.textContent = column.name;
    const stats = document.createElement("p");
    stats.textContent =
      `n = ${column.count.toLocaleString()}` +
      (column.missing
        ? `, non-numeric = ${column.missing.toLocaleString()}`
        : "") +
      (column.count
        ? `, mean = ${formatNumber(column.mean)}, std = ${formatNumber(column.std)}`
        : "");
    card.append(title, stats);
    if (column.bins.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "No numeric values.";
      card.append(empty);
      return card;
    }
    const width = 360;
    const height = 140;
    const top = 12;
    const bottom = 20;
    const left = 36;
    const chartHeight = height - top - bottom;
    const maxCount = Math.max(...column.bins.map((bin) => bin.count));
    const barWidth = (width - left) / column.bins.length;
    const svg = svgElement("svg", {
      viewBox: `0 0 ${width} ${height}`,
      role: "img",
      "aria-label": `Histogram of ${column.name}`,
    });
    svg.append(
      svgElement("line", {
        class: "axis",
        x1: left,
        y1: top + chartHeight,
        x2: width,
        y2: top + chartHeight,
      }),
    );
    column.bins.forEach((bin, index) => {
      const barHeight = maxCount ? (bin.count / maxCount) * chartHeight : 0;
      const bar = svgElement("rect", {
        class: "bar",
        x: left + index * barWidth + 0.5,
        y: top + chartHeight - barHeight,
        width: Math.max(1, barWidth - 1),
        height: barHeight,
      });
      const tooltip = svgElement("title", {});
      tooltip.textContent = `[${formatNumber(bin.start)}, ${formatNumber(bin.end)}${index === column.bins.length - 1 ? "]" : ")"}: ${bin.count.toLocaleString()}`;
      bar.append(tooltip);
      svg.append(bar);
    });
    const label = (text, x, y, anchor) => {
      const element = svgElement("text", { x, y, "text-anchor": anchor });
      element.textContent = text;
      svg.append(element);
    };
    label(maxCount.toLocaleString(), left - 4, top + 4, "end");
    label("0", left - 4, top + chartHeight, "end");
    label(formatNumber(column.min), left, height - 4, "start");
    label(formatNumber(column.max), width, height - 4, "end");
    card.append(svg);
    return card;
  }

  function correlationColor(value) {
    if (value === null) return "";
    const alpha = Math.abs(value) * 0.75;
    return value >= 0
      ? `rgba(220, 50, 47, ${alpha})`
      : `rgba(38, 139, 210, ${alpha})`;
  }

  function renderCorrelation(result) {
    const wrapper = document.createElement("div");
    wrapper.className = "correlation";
    const table = document.createElement("table");
    const headRow = document.createElement("tr");
    headRow.append(document.createElement("th"));
    result.names.forEach((name) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = name;
      th.title = name;
      headRow.append(th);
    });
    const thead = document.createElement("thead");
    thead.append(headRow);
    const tbody = document.createElement("tbody");
    result.values.forEach((row, i) => {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = result.names[i];
      th.title = result.names[i];
      tr.append(th);
      row.forEach((value, j) => {
        const td = document.createElement("td");
        td.textContent = value === null ? "—" : value.toFixed(2);
        td.style.backgroundColor = correlationColor(value);
        td.title = `${result.names[i]} × ${result.names[j]}: r = ${value === null ? "undefined" : value.toFixed(4)}, n = ${result.counts[i][j].toLocaleString()}`;
        tr.append(td);
      });
      tbody.append(tr);
    });
    table.append(thead, tbody);
    const note = document.createElement("p");
    note.textContent =
      "Pearson correlation over rows where both values are numeric. — means undefined (constant column or fewer than 2 values).";
    wrapper.append(table, note);
    return wrapper;
  }

  function renderAnalysis(message) {
    const title =
      message.kind === "histogram" ? "Histogram" : "Correlation matrix";
    analysisTitle.textContent = `${title} — ${message.sheet}${analysisLabel ? ` ${analysisLabel}` : ""}`;
    if (message.kind === "histogram") {
      const container = document.createElement("div");
      container.className = "histograms";
      message.result.forEach((column) =>
        container.append(renderHistogram(column)),
      );
      analysisContent.replaceChildren(container);
    } else {
      analysisContent.replaceChildren(renderCorrelation(message.result));
    }
    analysis.hidden = false;
  }

  function setupAnalysis() {
    document
      .getElementById("analysis-close")
      .addEventListener("click", hideAnalysis);
    analysis.addEventListener("mousedown", (event) => {
      if (event.target === analysis) hideAnalysis();
    });
    analysis.addEventListener("keydown", (event) => {
      if (event.key === "Escape") hideAnalysis();
    });
  }

  function setupHeaderOptions() {
    const update = () => {
      processing.setHeaders({
        columnNames: useColumnNames.checked,
        rowLabels: useRowLabels.checked,
      });
    };
    useColumnNames.addEventListener("change", update);
    useRowLabels.addEventListener("change", update);
  }

  setupResize();
  setupStepsResize();
  setupHeaderOptions();
  setupAnalysis();
  setupSelection();
  setupContextMenu();
  vscode.postMessage({ type: "ready" });
})();
