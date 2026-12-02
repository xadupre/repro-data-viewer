window.createProcessingEditor = (send, onHeaders) => {
  const controls = document.getElementById("pipeline-controls");
  const visual = document.getElementById("pipeline-visual");
  const list = document.getElementById("pipeline-steps");
  const json = document.getElementById("pipeline-json");
  const status = document.getElementById("pipeline-status");
  const error = document.getElementById("pipeline-error");
  const states = new Map();
  let selectedSheet;
  let nextControlId = 0;
  const operators = [
    ["eq", "Equals"],
    ["ne", "Not equal"],
    ["gt", ">"],
    ["ge", ">="],
    ["lt", "<"],
    ["le", "<="],
    ["contains", "Contains"],
    ["startsWith", "Starts with"],
    ["endsWith", "Ends with"],
    ["isEmpty", "Is empty"],
    ["isNotEmpty", "Is not empty"],
  ];
  const emptyOperator = (operator) =>
    ["isEmpty", "isNotEmpty"].includes(operator);
  const numericOperator = (operator) =>
    ["gt", "ge", "lt", "le"].includes(operator);
  const textOperator = (operator) =>
    ["contains", "startsWith", "endsWith"].includes(operator);
  const state = () => states.get(selectedSheet);
  const format = (pipeline) => JSON.stringify(pipeline, null, 2);
  const columnRef = (value) => (/^(g:|p:)/.test(value) ? value : Number(value));

  function button(text, action, disabled = false) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.disabled = disabled;
    element.addEventListener("click", action);
    return element;
  }

  function label(text, input) {
    const field = document.createElement("div");
    field.className = "processing-field";
    const element = document.createElement("label");
    input.id = `processing-input-${++nextControlId}`;
    element.htmlFor = input.id;
    element.textContent = text;
    if (input.type === "checkbox") field.append(input, element);
    else field.append(element, input);
    return field;
  }

  function select(options, value) {
    const element = document.createElement("select");
    for (const [key, text] of options) {
      const option = document.createElement("option");
      option.value = String(key);
      option.textContent = text;
      element.append(option);
    }
    element.value = String(value);
    return element;
  }

  function availableTables(index) {
    const info = state();
    const tables = new Map([["$source", info.sourceColumns]]);
    for (const [position, step] of info.draft.steps.slice(0, index).entries()) {
      if (!step.enabled) continue;
      const current = tables.get(step.source);
      if (current === undefined) continue;
      const columns =
        step.type === "pivot"
          ? info.applied &&
            format(info.applied.steps.slice(0, position + 1)) ===
              format(info.draft.steps.slice(0, position + 1)) &&
            info.pivotPreviews[position]
            ? info.pivotPreviews[position]
            : null
          : current === null
            ? null
            : step.type !== "columns"
              ? current
              : step.mode === "keep"
                ? step.columns.map(
                    (source) =>
                      current.find((item) => item.source === source) ?? {
                        source,
                        letter: String(source),
                        name: null,
                      },
                  )
                : current.filter((item) => !step.columns.includes(item.source));
      const target =
        step.output.mode === "create" ? step.output.name : step.source;
      if (target && (step.output.mode !== "create" || !tables.has(target)))
        tables.set(target, columns);
    }
    return tables;
  }

  function availableColumns(index, table) {
    const schema = availableTables(index).get(table);
    return schema === null || schema === undefined
      ? schema
      : schema.map((column) => column.source);
  }

  function columnOptions(index, table, selected) {
    const info = state();
    const available = availableColumns(index, table) ?? [];
    const titles = [
      ...(availableTables(index).get(table) ?? []),
      ...info.sourceColumns,
      ...info.pivotPreviews.flatMap((preview) => preview ?? []),
    ];
    return [...new Set([...available, ...selected])].map((source) => {
      const title = titles.find((column) => column.source === source);
      const name = title
        ? `${title.letter}${title.name === null ? "" : `: ${title.name}`}`
        : `Source column ${source}`;
      return [
        source,
        `${name}${available.includes(source) ? "" : " (removed)"}`,
      ];
    });
  }

  function changed() {
    const info = state();
    info.json = format(info.draft);
    info.jsonDirty = false;
    info.status =
      "Unapplied changes. Apply to update the grid and save locally.";
    info.error = "";
    json.value = info.json;
    updateStatus();
  }

  function updateStatus() {
    const info = state();
    controls.disabled = !info?.draft || !!info.pending;
    visual.disabled = !!info?.jsonDirty;
    status.textContent = info?.status || "Loading processing…";
    error.textContent = info?.error || "";
    error.hidden = !info?.error;
    document.getElementById("pipeline-add-filter").disabled = !info?.draft;
    document.getElementById("pipeline-add-pivot").disabled = !info?.draft;
  }

  function renderTableTarget(container, step, index) {
    const available = availableTables(index);
    const sources = [...available.keys()];
    if (!sources.includes(step.source)) sources.push(step.source);
    const source = select(
      sources.map((name) => [
        name,
        `${name === "$source" ? "Base table" : name}${available.has(name) ? "" : " (unavailable)"}`,
      ]),
      step.source,
    );
    source.addEventListener("change", () => {
      step.source = source.value;
      changed();
      render();
    });
    const output = select(
      [
        ["replace", "Update source table"],
        ["create", "Create another table"],
      ],
      step.output.mode,
    );
    output.addEventListener("change", () => {
      if (output.value === "replace") step.output = { mode: "replace" };
      else {
        const names = new Set(
          availableTables(state().draft.steps.length).keys(),
        );
        let counter = 1;
        while (names.has(`Table ${counter}`)) counter++;
        step.output = { mode: "create", name: `Table ${counter}` };
      }
      changed();
      render();
    });
    container.append(label("Source table", source), label("Result", output));
    if (step.output.mode === "create") {
      const name = document.createElement("input");
      name.type = "text";
      name.value = step.output.name;
      name.addEventListener("change", () => {
        const previous = step.output.name;
        step.output.name = name.value;
        if (previous && name.value && previous !== name.value) {
          for (const later of state().draft.steps.slice(index + 1))
            if (later.source === previous) later.source = name.value;
        }
        changed();
        render();
      });
      container.append(label("New table name", name));
    }
  }

  function renderFilter(container, step, index) {
    const source = select(
      columnOptions(index, step.source, [step.column]),
      step.column,
    );
    source.addEventListener("change", () => {
      step.column = columnRef(source.value);
      changed();
    });
    const operator = select(operators, step.operator);
    operator.addEventListener("change", () => {
      step.operator = operator.value;
      if (emptyOperator(step.operator)) delete step.value;
      else if (numericOperator(step.operator) && typeof step.value !== "number")
        step.value = 0;
      else if (textOperator(step.operator) || step.value === undefined)
        step.value = String(step.value ?? "");
      changed();
      render();
    });
    container.append(label("Column", source), label("Condition", operator));
    if (emptyOperator(step.operator)) return;
    const kind = typeof step.value;
    const types = numericOperator(step.operator)
      ? [["number", "Number"]]
      : textOperator(step.operator)
        ? [["string", "Text"]]
        : [
            ["string", "Text"],
            ["number", "Number"],
            ["boolean", "Boolean"],
          ];
    const type = select(types, kind);
    type.addEventListener("change", () => {
      step.value =
        type.value === "number" ? 0 : type.value === "boolean" ? true : "";
      changed();
      render();
    });
    const value =
      kind === "boolean"
        ? select(
            [
              ["true", "true"],
              ["false", "false"],
            ],
            String(step.value),
          )
        : document.createElement("input");
    if (kind !== "boolean") {
      value.type = kind === "number" ? "number" : "text";
      if (kind === "number") value.step = "any";
      value.value = String(step.value);
    }
    value.addEventListener("input", () => {
      step.value =
        kind === "number"
          ? value.value === ""
            ? NaN
            : Number(value.value)
          : kind === "boolean"
            ? value.value === "true"
            : value.value;
      changed();
    });
    container.append(label("Value type", type), label("Value", value));
  }

  function renderColumns(container, step, index) {
    const mode = select(
      [
        ["keep", "Keep columns"],
        ["exclude", "Exclude columns"],
      ],
      step.mode,
    );
    mode.addEventListener("change", () => {
      step.mode = mode.value;
      changed();
      render();
    });
    const columns = select(columnOptions(index, step.source, step.columns), "");
    columns.multiple = true;
    columns.size = Math.min(7, Math.max(2, columns.options.length));
    for (const option of columns.options)
      option.selected = step.columns.includes(columnRef(option.value));
    columns.addEventListener("change", () => {
      step.columns = [...columns.selectedOptions].map((option) =>
        columnRef(option.value),
      );
      changed();
      render();
    });
    container.append(
      label("Mode", mode),
      label("Columns (Ctrl/Cmd+click for several)", columns),
    );
  }

  function renderPivot(container, step, index) {
    const options = (selected) => columnOptions(index, step.source, selected);
    const group = select(options(step.groupBy), "");
    group.multiple = true;
    group.size = Math.min(7, Math.max(2, group.options.length));
    for (const option of group.options)
      option.selected = step.groupBy.includes(columnRef(option.value));
    group.addEventListener("change", () => {
      step.groupBy = [...group.selectedOptions].map((option) =>
        columnRef(option.value),
      );
      changed();
      render();
    });
    const category = select(options([step.pivotColumn]), step.pivotColumn);
    category.addEventListener("change", () => {
      step.pivotColumn = columnRef(category.value);
      changed();
    });
    const value = select(options([step.valueColumn]), step.valueColumn);
    value.addEventListener("change", () => {
      step.valueColumn = columnRef(value.value);
      changed();
    });
    const aggregate = select(
      [
        ["sum", "Sum"],
        ["mean", "Mean"],
        ["count", "Count non-empty"],
        ["min", "Minimum"],
        ["max", "Maximum"],
      ],
      step.aggregate,
    );
    aggregate.addEventListener("change", () => {
      step.aggregate = aggregate.value;
      changed();
    });
    container.append(
      label("Group by (optional; Ctrl/Cmd+click for several)", group),
      label("Column to pivot", category),
      label("Values column", value),
      label("Aggregation", aggregate),
    );
    const hint = document.createElement("p");
    hint.className = "processing-hint";
    hint.textContent =
      "Apply the pivot before adding steps that use its generated columns.";
    container.append(hint);
  }

  function render() {
    const info = state();
    list.replaceChildren();
    if (info?.draft) {
      info.draft.steps.forEach((step, index) => {
        const container = document.createElement("fieldset");
        container.className = "pipeline-step";
        const legend = document.createElement("legend");
        legend.textContent = `${index + 1}. ${step.type === "filter" ? "Row filter" : step.type === "pivot" ? "Pivot" : "Columns"}`;
        const enabled = document.createElement("input");
        enabled.type = "checkbox";
        enabled.checked = step.enabled;
        enabled.addEventListener("change", () => {
          step.enabled = enabled.checked;
          changed();
          render();
        });
        const actions = document.createElement("div");
        actions.className = "processing-actions";
        const move = (offset) => {
          const steps = info.draft.steps;
          [steps[index], steps[index + offset]] = [
            steps[index + offset],
            steps[index],
          ];
          changed();
          render();
        };
        actions.append(
          button("Move up", () => move(-1), index === 0),
          button(
            "Move down",
            () => move(1),
            index === info.draft.steps.length - 1,
          ),
          button("Remove", () => {
            info.draft.steps.splice(index, 1);
            changed();
            render();
          }),
        );
        container.append(legend, label("Enabled", enabled));
        renderTableTarget(container, step, index);
        if (step.type === "filter") renderFilter(container, step, index);
        else if (step.type === "pivot") renderPivot(container, step, index);
        else renderColumns(container, step, index);
        container.append(actions);
        list.append(container);
      });
      if (info.draft.steps.length === 0) {
        const empty = document.createElement("p");
        empty.className = "processing-hint";
        empty.textContent = "No processing steps.";
        list.append(empty);
      }
      onHeaders(info.draft.headers);
    }
    json.value = info?.json || "";
    updateStatus();
  }

  function request(type, withPipeline = false) {
    const info = state();
    if (!info?.draft || info.pending) return;
    let pipeline;
    if (withPipeline) {
      try {
        pipeline = info.jsonDirty ? JSON.parse(info.json) : info.draft;
      } catch (failure) {
        info.error = failure.message;
        updateStatus();
        return;
      }
    }
    info.pending = true;
    info.error = "";
    info.status = "Processing…";
    updateStatus();
    send({ type, sheet: selectedSheet, ...(withPipeline ? { pipeline } : {}) });
  }

  document
    .getElementById("pipeline-add-filter")
    .addEventListener("click", () => {
      const info = state();
      const source = info.activeTable;
      if (!availableTables(info.draft.steps.length).has(source)) {
        info.error =
          "The selected table is not available in the draft. Select another table or restore its creation step.";
        updateStatus();
        return;
      }
      const columns = availableColumns(info.draft.steps.length, source);
      if (columns === null) {
        info.error = "Apply the pivot before adding a step to this table.";
        updateStatus();
        return;
      }
      const column = columns?.[0];
      if (column === undefined) {
        info.error = "The selected table has no available columns.";
        updateStatus();
        return;
      }
      info.draft.steps.push({
        type: "filter",
        enabled: true,
        source,
        output: { mode: "replace" },
        column,
        operator: "isNotEmpty",
      });
      changed();
      render();
    });
  document
    .getElementById("pipeline-add-columns")
    .addEventListener("click", () => {
      const info = state();
      const source = info.activeTable;
      if (!availableTables(info.draft.steps.length).has(source)) {
        info.error =
          "The selected table is not available in the draft. Select another table or restore its creation step.";
        updateStatus();
        return;
      }
      const columns = availableColumns(info.draft.steps.length, source);
      if (columns === null || columns === undefined) {
        info.error = "Apply the pivot before adding a step to this table.";
        updateStatus();
        return;
      }
      info.draft.steps.push({
        type: "columns",
        enabled: true,
        source,
        output: { mode: "replace" },
        mode: "keep",
        columns: [...columns],
      });
      changed();
      render();
    });
  document
    .getElementById("pipeline-add-pivot")
    .addEventListener("click", () => {
      const info = state();
      const source = info.activeTable;
      const columns = availableColumns(info.draft.steps.length, source);
      if (columns === null || columns === undefined) {
        info.error =
          "The selected table is unavailable in the draft or has an unapplied pivot.";
        updateStatus();
        return;
      }
      if (columns.length === 0) {
        info.error = "The selected table has no available columns.";
        updateStatus();
        return;
      }
      info.draft.steps.push({
        type: "pivot",
        enabled: true,
        source,
        output: { mode: "replace" },
        groupBy: [],
        pivotColumn: columns[0],
        valueColumn: columns[0],
        aggregate: "sum",
      });
      changed();
      render();
    });
  document.getElementById("pipeline-reset").addEventListener("click", () => {
    state().draft.steps = [];
    changed();
    render();
  });
  document
    .getElementById("pipeline-apply")
    .addEventListener("click", () => request("pipeline", true));
  document
    .getElementById("pipeline-import")
    .addEventListener("click", () => request("pipeline-import"));
  document
    .getElementById("pipeline-export")
    .addEventListener("click", () => request("pipeline-export", true));
  document
    .getElementById("pipeline-use-json")
    .addEventListener("click", () => request("pipeline-validate", true));
  json.addEventListener("input", () => {
    const info = state();
    info.json = json.value;
    info.jsonDirty = true;
    info.error = "";
    info.status = "JSON edited. Validate it or apply it directly.";
    updateStatus();
  });

  return {
    selectSheet(name) {
      selectedSheet = name;
      if (!states.has(name))
        states.set(name, { status: "Loading processing…" });
      render();
    },
    receiveView(message) {
      const info = states.get(message.sheet);
      if (!info) return;
      const changedPipeline = format(info.applied) !== format(message.pipeline);
      if (!info.draft || changedPipeline) {
        info.draft = structuredClone(message.pipeline);
        info.json = format(info.draft);
        info.jsonDirty = false;
      }
      info.applied = structuredClone(message.pipeline);
      info.sourceColumns = message.sourceColumns;
      info.activeTable = message.activeTable;
      info.pivotPreviews = message.pivotPreviews;
      if (message.pipelineError) info.error = message.pipelineError;
      if (!info.status || info.status === "Loading processing…")
        info.status = "Processing ready for this file and sheet.";
      if (message.sheet === selectedSheet) render();
    },
    receiveMessage(message) {
      const info = states.get(message.sheet);
      if (!info) return;
      info.pending = false;
      if (message.type === "pipeline-error") {
        info.error = message.message;
        info.status = "Processing failed. Fix the draft and apply again.";
      } else if (message.type === "pipeline-draft") {
        info.draft = structuredClone(message.pipeline);
        info.json = format(info.draft);
        info.jsonDirty = false;
        info.error = "";
        info.status = "JSON validated. Apply to update the grid.";
      } else if (message.type === "pipeline-saved") {
        info.draft = structuredClone(info.applied);
        info.json = format(info.draft);
        info.jsonDirty = false;
        info.status =
          "Saved locally for this file and sheet in this workspace.";
        info.error = "";
      } else if (message.type === "pipeline-exported") {
        info.status = "Processing JSON saved. The grid is unchanged.";
      } else info.status = "Ready.";
      if (message.sheet === selectedSheet) render();
    },
    setHeaders(headers) {
      const info = state();
      if (!info?.draft) return;
      if (info.pending) {
        onHeaders(info.draft.headers);
        return;
      }
      if (info.jsonDirty) {
        info.error =
          "Validate or apply the JSON edits before changing header options.";
        onHeaders(info.draft.headers);
        updateStatus();
        return;
      }
      info.draft.headers = { ...headers };
      changed();
      request("pipeline", true);
    },
  };
};
