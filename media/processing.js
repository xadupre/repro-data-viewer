window.createProcessingEditor = (send, onHeaders) => {
  const controls = document.getElementById("pipeline-controls");
  const body = document.getElementById("processing-body");
  const empty = document.getElementById("processing-empty");
  const title = document.getElementById("processing-title");
  const actions = document.getElementById("sql-actions");
  const run = document.getElementById("pipeline-run");
  const status = document.getElementById("pipeline-status");
  const error = document.getElementById("pipeline-error");
  const sqlInput = document.getElementById("pipeline-sql");
  let shownSql;
  const states = new Map();
  let selectedSheet;
  const state = () => states.get(selectedSheet);
  const format = (pipeline) => JSON.stringify(pipeline);

  function target() {
    const info = state();
    return info?.draft?.tables.find((table) => table.name === info.targetName);
  }

  function updateStatus() {
    const info = state();
    controls.disabled = !info?.draft || !!info.pending;
    run.disabled = controls.disabled;
    document.getElementById("table-add").disabled =
      !info?.draft || !!info.pending;
    status.textContent = info?.status || "";
    error.textContent = info?.error || "";
    error.hidden = !info?.error;
  }

  function render() {
    const info = state();
    const table = target();
    title.textContent = table ? `SQL · ${table.name}` : "SQL";
    body.hidden = !table;
    actions.hidden = !table;
    empty.hidden = !!table;
    const text = table
      ? (info.sqlDrafts?.get(table.name) ?? table.sql ?? "")
      : "";
    const key = `${selectedSheet}\0${table?.name}\0${text}`;
    if (key !== shownSql) {
      shownSql = key;
      if (sqlInput.value !== text) {
        sqlInput.value = text;
        sqlInput.dispatchEvent(new Event("input"));
      }
    }
    if (info?.draft) onHeaders(info.draft.headers);
    updateStatus();
  }

  function request(type) {
    const info = state();
    if (!info?.draft || info.pending) return;
    info.pending = true;
    info.error = "";
    info.status = "Processing…";
    updateStatus();
    send({
      type,
      sheet: selectedSheet,
      result: info.targetName,
      pipeline: info.draft,
    });
  }

  function runSql() {
    const info = state();
    const table = target();
    if (!table || info.pending) return;
    info.pending = true;
    info.error = "";
    info.status = "Running SQL…";
    updateStatus();
    send({
      type: "pipeline-sql",
      sheet: selectedSheet,
      table: table.name,
      sql: sqlInput.value,
    });
  }

  sqlInput.addEventListener("input", () => {
    const info = state();
    const table = target();
    if (!table) return;
    info.sqlDrafts ??= new Map();
    if (sqlInput.value === (table.sql ?? "")) info.sqlDrafts.delete(table.name);
    else info.sqlDrafts.set(table.name, sqlInput.value);
    shownSql = `${selectedSheet}\0${table.name}\0${sqlInput.value}`;
  });
  sqlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      runSql();
    }
  });
  document.getElementById("pipeline-run").addEventListener("click", runSql);

  return {
    createTable(source) {
      const info = state();
      if (!info?.draft || info.pending) return;
      if (
        source !== "$source" &&
        !info.draft.tables.some((table) => table.name === source)
      )
        return;
      const base = `${source === "$source" ? selectedSheet : source}_result`
        .toLowerCase()
        .replace(/\s+/g, "_");
      let name = base;
      let suffix = 2;
      while (info.draft.tables.some((table) => table.name === name))
        name = `${base}_${suffix++}`;
      info.draft.tables.push({ source, name });
      info.targetName = name;
      request("pipeline-replay");
    },
    selectSheet(name, table) {
      selectedSheet = name;
      if (!states.has(name)) states.set(name, {});
      states.get(name).targetName = table === "$source" ? undefined : table;
      render();
    },
    receiveView(message) {
      const info = states.get(message.sheet);
      if (!info) return;
      if (!info.draft || format(info.applied) !== format(message.pipeline))
        info.draft = structuredClone(message.pipeline);
      info.applied = structuredClone(message.pipeline);
      if (typeof message.activeTable === "string")
        info.targetName =
          message.activeTable === "$source" ? undefined : message.activeTable;
      if (message.pipelineError) info.error = message.pipelineError;
      if (message.sheet === selectedSheet) render();
    },
    receiveMessage(message) {
      const info = states.get(message.sheet);
      if (!info) return;
      info.pending = false;
      info.status = "";
      if (message.type === "pipeline-error") {
        info.error = message.message;
        info.draft = structuredClone(info.applied);
      } else if (message.type === "pipeline-saved") {
        info.draft = structuredClone(info.applied);
        info.error = "";
        if (info.sqlDrafts)
          for (const table of info.draft.tables)
            if (info.sqlDrafts.get(table.name) === table.sql)
              info.sqlDrafts.delete(table.name);
      } else info.draft = structuredClone(info.applied);
      if (!target()) info.targetName = undefined;
      if (message.sheet === selectedSheet) render();
    },
    setHeaders(headers) {
      const info = state();
      if (!info?.draft) return;
      if (info.pending) {
        onHeaders(info.draft.headers);
        return;
      }
      info.draft.headers = { ...headers };
      request("pipeline");
    },
  };
};
