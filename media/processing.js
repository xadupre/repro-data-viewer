window.createProcessingEditor = (send, onHeaders) => {
  const controls = document.getElementById("pipeline-controls");
  const body = document.getElementById("processing-body");
  const empty = document.getElementById("processing-empty");
  const title = document.getElementById("processing-title");
  const status = document.getElementById("pipeline-status");
  const error = document.getElementById("pipeline-error");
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
    empty.hidden = !!table;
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
