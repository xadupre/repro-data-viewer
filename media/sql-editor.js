((root) => {
  const simpleName = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const identifier = (name) =>
    simpleName.test(name) ? name : `"${name.replaceAll('"', '""')}"`;

  /**
   * Splits a script on semicolons outside quotes and comments. `code` has
   * comments blanked out so offsets match `text`.
   */
  function splitSql(text) {
    const separators = [];
    let code = "";
    let unterminated;
    let index = 0;
    while (index < text.length) {
      const char = text[index];
      if (char === "'" || char === '"') {
        let end = index + 1;
        while (end < text.length) {
          if (text[end] === char && text[end + 1] === char) end += 2;
          else if (text[end] === char) break;
          else end++;
        }
        if (end >= text.length) {
          unterminated ??= char === "'" ? "string" : "quoted name";
          end = text.length - 1;
        }
        code += text.slice(index, end + 1);
        index = end + 1;
      } else if (text.startsWith("--", index)) {
        const end = text.indexOf("\n", index);
        const stop = end < 0 ? text.length : end;
        code += " ".repeat(stop - index);
        index = stop;
      } else if (text.startsWith("/*", index)) {
        const end = text.indexOf("*/", index + 2);
        const stop = end < 0 ? text.length : end + 2;
        if (end < 0) unterminated ??= "comment";
        code += text.slice(index, stop).replace(/[^\n]/g, " ");
        index = stop;
      } else {
        if (char === ";") separators.push(index);
        code += char;
        index++;
      }
    }
    return { code, separators, unterminated };
  }

  /** Parses `name = <sql>; ...`; the table is the result of the last statement. */
  function parseSqlScript(text) {
    const { code, separators, unterminated } = splitSql(text);
    const statements = [];
    const errors = [];
    if (unterminated) errors.push(`Unterminated ${unterminated}.`);
    const bounds = [-1, ...separators, text.length];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const start = bounds[i] + 1;
      const end = bounds[i + 1];
      const segment = code.slice(start, end);
      const number = i + 1;
      if (!segment.trim()) {
        if (i + 2 < bounds.length) errors.push(`Statement ${number} is empty.`);
        continue;
      }
      const match =
        /^\s*(?:([A-Za-z_][A-Za-z0-9_]*)|"((?:[^"]|"")*)")\s*=(?!=)/.exec(
          segment,
        );
      if (!match) {
        errors.push(`Statement ${number}: expected name = <sql>.`);
        continue;
      }
      const name = match[1] ?? match[2].replaceAll('""', '"');
      const sql = text.slice(start + match[0].length, end).trim();
      if (!name) errors.push(`Statement ${number}: the name is empty.`);
      else if (statements.some((statement) => statement.name === name))
        errors.push(
          `Statement ${number}: ${identifier(name)} is already defined.`,
        );
      if (!code.slice(start + match[0].length, end).trim())
        errors.push(
          `Statement ${number}: missing SQL after ${identifier(name)} =.`,
        );
      statements.push({ name, sql, start, end });
    }
    return { statements, separators, errors };
  }

  function createSqlEditor(input, list, errorElement, describe) {
    let tables = [];
    let items = [];
    let active = 0;
    let start = -1;
    let described = [];
    let describeTimer;
    const mirror = document.createElement("div");
    mirror.className = "sql-mirror";
    mirror.setAttribute("aria-hidden", "true");
    input.before(mirror);

    function layout() {
      const style = getComputedStyle(input);
      for (const property of [
        "fontFamily",
        "fontSize",
        "fontWeight",
        "lineHeight",
        "letterSpacing",
        "tabSize",
        "paddingTop",
        "paddingRight",
        "paddingBottom",
        "paddingLeft",
      ])
        mirror.style[property] = style[property];
      mirror.style.left = `${input.offsetLeft + input.clientLeft}px`;
      mirror.style.top = `${input.offsetTop + input.clientTop}px`;
      mirror.style.width = `${input.clientWidth}px`;
      mirror.style.height = `${input.clientHeight}px`;
    }

    function separate(separators) {
      const text = input.value;
      const markers = [];
      const nodes = [];
      let previous = 0;
      for (const position of separators) {
        nodes.push(document.createTextNode(text.slice(previous, position + 1)));
        const marker = document.createElement("span");
        marker.textContent = "\u200b";
        markers.push(marker);
        nodes.push(marker);
        previous = position + 1;
      }
      nodes.push(document.createTextNode(`${text.slice(previous)}\u200b`));
      mirror.replaceChildren(...nodes);
      layout();
      for (const marker of markers) {
        const line = document.createElement("div");
        line.className = "sql-separator";
        line.style.top = `${marker.offsetTop + marker.offsetHeight}px`;
        mirror.append(line);
      }
      mirror.scrollTop = input.scrollTop;
    }

    /** Statements defined before `position`, with their known columns. */
    function variablesBefore(position) {
      return parseSqlScript(input.value)
        .statements.filter((statement) => statement.end < position)
        .map(({ name }) => ({
          name,
          columns:
            described.find(
              (item) => item.name.toLowerCase() === name.toLowerCase(),
            )?.columns ?? [],
        }));
    }

    function atCandidates() {
      const variables = variablesBefore(start);
      const name = (item) => ({
        search: item.name.toLowerCase(),
        text: identifier(item.name),
      });
      const columns = (item) =>
        item.columns.map((column) => ({
          search: `${item.name}.${column}`.toLowerCase(),
          text: `${identifier(item.name)}.${identifier(column)}`,
        }));
      return [
        ...variables.map(name),
        ...tables.map(name),
        ...variables.flatMap(columns),
        ...tables.flatMap(columns),
      ];
    }

    /** Columns of a variable, table or sheet, variables first like SQLite. */
    function columnsOf(owner, position) {
      const key = owner.toLowerCase();
      const found = [...variablesBefore(position).reverse(), ...tables].find(
        (item) => item.name.toLowerCase() === key,
      );
      return found?.columns.map((column) => ({
        search: column.toLowerCase(),
        text: identifier(column),
      }));
    }

    function validate() {
      const { separators, errors } = parseSqlScript(input.value);
      separate(separators);
      const message = input.value.trim() ? errors.join(" ") : "";
      if (errorElement) {
        errorElement.textContent = message;
        errorElement.hidden = !message;
      }
      if (message) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }

    function close() {
      start = -1;
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }

    function highlight(index) {
      active = index;
      [...list.children].forEach((option, position) =>
        option.setAttribute("aria-selected", String(position === active)),
      );
      const option = list.children[active];
      if (!option) return;
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView?.({ block: "nearest" });
    }

    function choose(index) {
      const item = items[index];
      if (!item) return;
      input.setRangeText(item.text, start, input.selectionStart, "end");
      close();
      input.focus();
    }

    function place(before) {
      const rect = input.getBoundingClientRect();
      const style = getComputedStyle(input);
      const lineHeight =
        parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 16;
      const line = before.split("\n").length;
      const caret =
        rect.top +
        (parseFloat(style.paddingTop) || 0) +
        line * lineHeight -
        input.scrollTop;
      const height = list.offsetHeight;
      const below = Math.min(caret, rect.bottom);
      list.style.left = `${rect.left}px`;
      list.style.width = `${rect.width}px`;
      list.style.top = `${
        below + height > window.innerHeight
          ? Math.max(0, caret - lineHeight - height)
          : below
      }px`;
    }

    function update() {
      const caret = input.selectionStart;
      const before = input.value.slice(0, caret);
      if (input.selectionEnd !== caret) {
        close();
        return;
      }
      const at = /(^|[^\w@])@([^\s@]*)$/.exec(before);
      const dot =
        /(?:^|[^\w"@.])(?:([A-Za-z_][A-Za-z0-9_]*)|"((?:[^"]|"")*)")\.(\w*)$/.exec(
          before,
        );
      let query;
      if (at) {
        start = caret - at[2].length - 1;
        query = at[2].toLowerCase();
        items = atCandidates();
      } else if (dot) {
        start = caret - dot[3].length;
        query = dot[3].toLowerCase();
        items = columnsOf(dot[1] ?? dot[2].replaceAll('""', '"'), start);
        if (!items) {
          close();
          return;
        }
      } else {
        close();
        return;
      }
      // Match the start of a name or of a column.
      items = items.filter(
        (item) =>
          item.search.startsWith(query) || item.search.includes(`.${query}`),
      );
      list.replaceChildren(
        ...items.map((item, index) => {
          const option = document.createElement("div");
          option.id = `sql-completion-${index}`;
          option.setAttribute("role", "option");
          option.textContent = item.text;
          option.addEventListener("mousedown", (event) => {
            event.preventDefault();
            choose(index);
          });
          return option;
        }),
      );
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "sql-completion-empty";
        empty.textContent = "No match.";
        list.append(empty);
      }
      list.hidden = false;
      place(before);
      input.setAttribute("aria-expanded", "true");
      highlight(0);
    }

    input.addEventListener("input", () => {
      validate();
      update();
      if (!describe) return;
      clearTimeout(describeTimer);
      describeTimer = setTimeout(() => describe(input.value), 250);
    });
    input.addEventListener("scroll", () => {
      mirror.scrollTop = input.scrollTop;
    });
    if (typeof ResizeObserver !== "undefined")
      new ResizeObserver(() =>
        separate(parseSqlScript(input.value).separators),
      ).observe(input);
    validate();
    input.addEventListener("click", update);
    input.addEventListener("keyup", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        update();
    });
    input.addEventListener("blur", close);
    input.addEventListener("keydown", (event) => {
      if (list.hidden) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (items.length)
          highlight(
            (active + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
              items.length,
          );
      } else if (
        (event.key === "Enter" && !event.ctrlKey && !event.metaKey) ||
        event.key === "Tab"
      ) {
        if (!items.length) return;
        event.preventDefault();
        choose(active);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    });

    return {
      setTables(value) {
        tables = value;
        if (!list.hidden) update();
      },
      /** Columns of the script's variables, computed by the extension. */
      setVariables(sql, value) {
        if (sql !== input.value) return;
        described = value;
        if (!list.hidden) update();
      },
      validate,
    };
  }

  const api = { createSqlEditor, parseSqlScript };
  if (typeof module !== "undefined") module.exports = api;
  else Object.assign(root, api);
})(globalThis);
