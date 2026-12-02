window.createProcessingEditor = (send, onHeaders) => {
  const controls = document.getElementById("pipeline-controls");
  const list = document.getElementById("pipeline-steps");
  const targetElement = document.getElementById("pipeline-target");
  const processing = document.getElementById("processing");
  const status = document.getElementById("pipeline-status");
  const error = document.getElementById("pipeline-error");
  const states = new Map();
  let selectedSheet;
  let nextControlId = 0;
  let activeInput;
  const state = () => states.get(selectedSheet);
  const format = (pipeline) => JSON.stringify(pipeline, null, 2);
  const columnRef = (value) => (/^(g:|p:)/.test(value) ? value : Number(value));

  function target() {
    const info = state();
    if (!info?.draft) return undefined;
    const selected = info.draft.tables.find(
      (table) => table.name === info.targetName,
    );
    if (selected) return selected;
    return undefined;
  }

  function visibleSteps() {
    const name = target()?.name;
    return (
      state()
        ?.draft?.steps.map((step, index) => ({ step, index }))
        .filter(({ step }) => step.source === name) ?? []
    );
  }

  function appendStep(step) {
    const info = state();
    const current = info.draft.tables.indexOf(target());
    const later = new Set(
      info.draft.tables.slice(current + 1).map((table) => table.name),
    );
    const next = info.draft.steps.findIndex((item) => later.has(item.source));
    const index = next < 0 ? info.draft.steps.length : next;
    info.draft.steps.splice(index, 0, step);
    info.expanded.splice(index, 0, true);
  }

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
    for (const table of info.draft.tables) {
      tables.set(table.name, tables.get(table.source) ?? null);
      for (const [position, step] of info.draft.steps.entries()) {
        if (position >= index || step.source !== table.name) continue;
        if (!step.enabled) continue;
        const current = tables.get(step.source);
        if (current === undefined) continue;
        const columns =
          step.type === "pivot" ||
          (step.type === "columns" && "expression" in step)
            ? info.applied &&
              format(info.applied.tables) === format(info.draft.tables) &&
              format(info.applied.steps.slice(0, position + 1)) ===
                format(info.draft.steps.slice(0, position + 1)) &&
              info.stepPreviews[position]
              ? info.stepPreviews[position]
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
                  : current.filter(
                      (item) => !step.columns.includes(item.source),
                    );
        tables.set(step.source, columns);
      }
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
      ...info.stepPreviews.flatMap((preview) => preview ?? []),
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
    info.status =
      "Unapplied changes. Replay to update the grid and save locally.";
    info.error = "";
    updateSummaries();
    updateStatus();
  }

  function updateSummaries() {
    visibleSteps().forEach(({ step, index }, position) => {
      const summary = list.children[position]?.querySelector("summary");
      if (!summary) return;
      let description;
      if (step.type === "pivot") {
        const schema = availableTables(index).get(step.source);
        const name = (ref) => columnToken(schema, ref).text;
        description = `${step.aggregate}(${name(step.valueColumn)})${step.groupBy.length ? ` by ${step.groupBy.map(name).join(", ")}` : ""}; pivot ${name(step.pivotColumn)}`;
      } else {
        description = expressionText(step, index).text || "Empty expression";
      }
      description = description.replace(/\s+/g, " ").trim();
      const characters = Array.from(description);
      summary.querySelector(".pipeline-step-preview").textContent =
        characters.length > 60
          ? `${characters.slice(0, 60).join("")}…`
          : description;
      summary.title = description;
    });
  }

  function updateStatus() {
    const info = state();
    controls.disabled = !info?.draft || !!info.pending;
    document.getElementById("table-add").disabled =
      !info?.draft || !!info.pending;
    status.textContent = info?.status || "Loading processing…";
    error.textContent = info?.error || "";
    error.hidden = !info?.error;
    document.getElementById("pipeline-add-filter").disabled = !info?.draft;
    document.getElementById("pipeline-add-pivot").disabled = !info?.draft;
  }

  function renderTableTarget() {
    targetElement.replaceChildren();
    const info = state();
    const table = target();
    if (!table) return;
    const options = () =>
      [
        "$source",
        ...info.draft.tables
          .slice(0, info.draft.tables.indexOf(table))
          .map((item) => item.name),
      ].map((name) => [name, name === "$source" ? selectedSheet : name]);
    const source = select(options(), table.source);
    source.addEventListener("change", () => {
      table.source = source.value;
      for (const { step } of visibleSteps()) delete step.bindings;
      changed();
      render();
    });
    const result = document.createElement("input");
    result.type = "text";
    result.value = table.name;
    result.required = true;
    result.title =
      "Name of the result table. The source table is never overwritten.";
    result.addEventListener("input", () => {
      const name = result.value.trim();
      if (
        !name ||
        name === "$source" ||
        info.draft.tables.some((item) => item !== table && item.name === name)
      ) {
        const message =
          "Enter a non-empty, unique result name, different from $source.";
        result.setCustomValidity(message);
        info.error = message;
        updateStatus();
        return;
      }
      result.setCustomValidity("");
      const previous = table.name;
      for (const step of info.draft.steps)
        if (step.source === previous) step.source = name;
      for (const later of info.draft.tables)
        if (later !== table && later.source === previous) later.source = name;
      table.name = name;
      info.targetName = name;
      changed();
    });
    const row = document.createElement("div");
    row.className = "processing-target";
    row.append(label("Source", source), label("Result", result));
    targetElement.append(row);
  }

  function columnToken(schema, ref) {
    const title = schema?.find((column) => column.source === ref);
    if (title) {
      const name = title.name ?? title.letter;
      let candidates = schema.filter((column) => column.name === name);
      if (!candidates.length)
        candidates = schema.filter((column) => column.letter === name);
      if (candidates.length === 1 && candidates[0].source === ref)
        return {
          text: `\`${name.replaceAll("`", "``")}\``,
          binding: { name, column: ref },
        };
    }
    return { text: `col(${JSON.stringify(ref)})` };
  }

  function expressionText(step, index) {
    const schema = availableTables(index).get(step.source);
    const bindings = [];
    const token = (ref) => {
      const column = columnToken(schema, ref);
      if (
        column.binding &&
        !bindings.some((binding) => binding.name === column.binding.name)
      )
        bindings.push(column.binding);
      return column.text;
    };
    let text = step.expression;
    if (text === undefined && step.type === "filter") {
      const operators = {
        eq: "=",
        ne: "!=",
        gt: ">",
        ge: ">=",
        lt: "<",
        le: "<=",
        contains: "CONTAINS",
        startsWith: "STARTSWITH",
        endsWith: "ENDSWITH",
        isEmpty: "IS EMPTY",
        isNotEmpty: "IS NOT EMPTY",
      };
      text = `${token(step.column)} ${operators[step.operator]}${step.value === undefined ? "" : ` ${JSON.stringify(step.value)}`}`;
    } else if (text === undefined) {
      text = step.columns.length
        ? `${step.mode === "exclude" ? "* EXCEPT " : ""}${step.columns.map(token).join(", ")}`
        : step.mode === "exclude"
          ? "*"
          : "NONE";
    }
    return { text, bindings };
  }

  function renderExpression(container, step, index) {
    const { text, bindings } = expressionText(step, index);
    const input = document.createElement("textarea");
    input.rows = 1;
    input.spellcheck = false;
    input.className = "pipeline-expression";
    input.value = text;
    input.placeholder =
      step.type === "filter"
        ? 'Units >= 10 AND Product != "Pen"'
        : "Product, Revenue";
    input.title =
      step.type === "filter"
        ? "Click a column to insert its name. Comparisons, AND / OR / NOT, parentheses, CONTAINS, STARTSWITH, ENDSWITH, IS [NOT] EMPTY."
        : "Click columns to insert their names. Comma-separated names, * for all, * EXCEPT names to exclude, NONE for no columns.";
    input.addEventListener("focus", () => {
      activeInput = { input, step, index, sheet: selectedSheet };
    });
    input.addEventListener("input", () => {
      if (!("expression" in step)) {
        for (const key of ["column", "operator", "value", "mode", "columns"])
          delete step[key];
        step.bindings = bindings;
      }
      step.expression = input.value;
      changed();
    });
    container.append(
      label(step.type === "filter" ? "Filter" : "Columns", input),
    );
  }

  function renderPivot(container, step, index) {
    const options = (selected) => columnOptions(index, step.source, selected);
    const group = select(options(step.groupBy), "");
    group.multiple = true;
    group.title = "Optional grouping columns; Ctrl/Cmd+click for several.";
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
      label("Group by", group),
      label("Column to pivot", category),
      label("Values column", value),
      label("Aggregation", aggregate),
    );
    const hint = document.createElement("p");
    hint.className = "processing-hint";
    hint.textContent =
      "Replay the pivot before adding steps that use its generated columns.";
    container.append(hint);
  }

  function render() {
    const info = state();
    activeInput = undefined;
    list.replaceChildren();
    renderTableTarget();
    processing.hidden = !target();
    if (info?.draft && target()) {
      info.expanded = info.draft.steps.map(
        (_, index) => info.expanded?.[index] ?? true,
      );
      const steps = visibleSteps();
      steps.forEach(({ step, index }, position) => {
        const container = document.createElement("details");
        container.className = "pipeline-step";
        container.open = info.expanded[index] ?? true;
        container.addEventListener("toggle", () => {
          if (!container.isConnected) return;
          info.expanded[index] = container.open;
          if (!container.open && activeInput?.step === step)
            activeInput = undefined;
        });
        const legend = document.createElement("summary");
        const title = document.createElement("span");
        title.textContent = `${position + 1}. ${step.type === "filter" ? "Filter" : step.type === "pivot" ? "Pivot" : "Columns"}`;
        const preview = document.createElement("span");
        preview.className = "pipeline-step-preview";
        const remove = button("Remove", (event) => {
          event.preventDefault();
          event.stopPropagation();
          info.draft.steps.splice(index, 1);
          info.expanded.splice(index, 1);
          changed();
          render();
        });
        remove.className = "pipeline-step-remove";
        remove.setAttribute("aria-label", `Remove step ${position + 1}`);
        legend.append(title, preview, remove);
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
          const other = steps[position + offset].index;
          const all = info.draft.steps;
          [all[index], all[other]] = [all[other], all[index]];
          [info.expanded[index], info.expanded[other]] = [
            info.expanded[other] ?? true,
            info.expanded[index] ?? true,
          ];
          changed();
          render();
        };
        actions.append(
          button("Move up", () => move(-1), position === 0),
          button("Move down", () => move(1), position === steps.length - 1),
        );
        container.append(legend, label("Enabled", enabled));
        if (step.type === "pivot") renderPivot(container, step, index);
        else renderExpression(container, step, index);
        container.append(actions);
        list.append(container);
      });
      if (steps.length === 0) {
        const empty = document.createElement("p");
        empty.className = "processing-hint";
        empty.textContent = "No processing steps.";
        list.append(empty);
      }
      updateSummaries();
    }
    if (info?.draft) onHeaders(info.draft.headers);
    updateStatus();
  }

  function request(type, withPipeline = false) {
    const info = state();
    if (!info?.draft || info.pending) return;
    if (
      withPipeline &&
      targetElement.querySelector("input")?.reportValidity() === false
    )
      return;
    info.pending = true;
    info.error = "";
    info.status = "Processing…";
    updateStatus();
    send({
      type,
      sheet: selectedSheet,
      result: info.targetName,
      ...(withPipeline ? { pipeline: info.draft } : {}),
    });
  }

  document
    .getElementById("pipeline-add-filter")
    .addEventListener("click", () => {
      const info = state();
      const source = target().name;
      if (!availableTables(info.draft.steps.length).has(source)) {
        info.error =
          "The selected table is not available in the draft. Select another table or restore its creation step.";
        updateStatus();
        return;
      }
      const columns = availableColumns(info.draft.steps.length, source);
      if (columns === null) {
        info.error =
          "Replay the preceding steps before using their result columns.";
        updateStatus();
        return;
      }
      const column = columns?.[0];
      if (column === undefined) {
        info.error = "The selected table has no available columns.";
        updateStatus();
        return;
      }
      appendStep({
        type: "filter",
        enabled: true,
        source,
        output: { mode: "replace" },
        expression: "",
      });
      changed();
      render();
      list.lastElementChild.querySelector(".pipeline-expression").focus();
    });
  document
    .getElementById("pipeline-add-columns")
    .addEventListener("click", () => {
      const info = state();
      const source = target().name;
      if (!availableTables(info.draft.steps.length).has(source)) {
        info.error =
          "The selected table is not available in the draft. Select another table or restore its creation step.";
        updateStatus();
        return;
      }
      const columns = availableColumns(info.draft.steps.length, source);
      if (columns === null || columns === undefined) {
        info.error =
          "Replay the preceding steps before using their result columns.";
        updateStatus();
        return;
      }
      appendStep({
        type: "columns",
        enabled: true,
        source,
        output: { mode: "replace" },
        expression: "*",
      });
      changed();
      render();
      list.lastElementChild.querySelector(".pipeline-expression").focus();
    });
  document
    .getElementById("pipeline-add-pivot")
    .addEventListener("click", () => {
      const info = state();
      const source = target().name;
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
      appendStep({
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
  document
    .getElementById("pipeline-replay")
    .addEventListener("click", () => request("pipeline-replay", true));
  document
    .getElementById("pipeline-import")
    .addEventListener("click", () => request("pipeline-import"));
  document
    .getElementById("pipeline-export")
    .addEventListener("click", () => request("pipeline-export", true));
  document.addEventListener("focusin", (event) => {
    if (activeInput && event.target !== activeInput.input)
      activeInput = undefined;
  });

  return {
    createTable(source) {
      const info = state();
      if (!info?.draft || info.pending) return;
      if (
        source !== "$source" &&
        !info.draft.tables.some((table) => table.name === source)
      ) {
        info.error =
          "Replay the source table's changes before creating another result.";
        updateStatus();
        return;
      }
      const base = `${source === "$source" ? selectedSheet : source} result`;
      let name = base;
      let suffix = 2;
      while (info.draft.tables.some((table) => table.name === name))
        name = `${base} (${suffix++})`;
      info.draft.tables.push({ source, name });
      info.targetName = name;
      changed();
      render();
      targetElement.querySelector("input").focus();
    },
    insertColumn(view, column) {
      if (
        !activeInput?.input.isConnected ||
        activeInput.sheet !== view.sheet ||
        state().pending
      )
        return false;
      const { input, step, index } = activeInput;
      const schema = availableTables(index).get(step.source);
      const ref = view.columnRefs[column];
      if (!schema?.some((item) => item.source === ref)) {
        state().error =
          "Display this step's source table to insert one of its available columns.";
        updateStatus();
        return true;
      }
      const columnName = columnToken(schema, ref);
      const conflicting =
        columnName.binding &&
        step.bindings?.some(
          (binding) =>
            binding.name === columnName.binding.name && binding.column !== ref,
        );
      const token = conflicting
        ? `col(${JSON.stringify(ref)})`
        : columnName.text;
      if (step.type === "columns" && input.value.trim() === "*") input.select();
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const before = input.value.slice(0, start);
      const after = input.value.slice(end);
      const prefix =
        before && !/\s$/.test(before)
          ? step.type === "columns" && !before.endsWith(",")
            ? ", "
            : " "
          : "";
      const separator =
        step.type === "columns" && before.trim() && !/,\s*$/.test(before)
          ? prefix || ", "
          : prefix;
      input.setRangeText(
        `${separator}${token}${after && !/^[\s,)]/.test(after) ? " " : ""}`,
        start,
        end,
        "end",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      return true;
    },
    selectSheet(name, table) {
      selectedSheet = name;
      if (!states.has(name))
        states.set(name, { status: "Loading processing…" });
      states.get(name).activeTable = table;
      states.get(name).targetName = table === "$source" ? undefined : table;
      render();
    },
    receiveView(message) {
      const info = states.get(message.sheet);
      if (!info) return;
      const changedPipeline = format(info.applied) !== format(message.pipeline);
      if (!info.draft || changedPipeline) {
        info.draft = structuredClone(message.pipeline);
      }
      info.applied = structuredClone(message.pipeline);
      info.sourceColumns = message.sourceColumns;
      info.activeTable = message.activeTable;
      info.stepPreviews = message.stepPreviews;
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
        info.status = "Processing failed. Fix the draft and replay again.";
      } else if (message.type === "pipeline-saved") {
        info.draft = structuredClone(info.applied);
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
      info.draft.headers = { ...headers };
      changed();
      request("pipeline", true);
    },
  };
};
