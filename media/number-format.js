((root) => {
  const formatters = {
    integer: new Intl.NumberFormat(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }),
    decimal2: new Intl.NumberFormat(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    decimal4: new Intl.NumberFormat(undefined, {
      minimumFractionDigits: 4,
      maximumFractionDigits: 4,
    }),
    scientific: new Intl.NumberFormat(undefined, {
      notation: "scientific",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
    percent: new Intl.NumberFormat(undefined, {
      style: "percent",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
  };

  function createColumnFormats() {
    const tables = new Map();
    const tableKey = (sheet, table) => JSON.stringify([sheet, table]);

    return {
      set(view, columns, format) {
        if (format !== "general" && !Object.hasOwn(formatters, format))
          throw new Error("Unsupported number format.");
        const key = tableKey(view.sheet, view.activeTable);
        let formats = tables.get(key);
        if (!formats) {
          formats = new Map();
          tables.set(key, formats);
        }
        for (const column of columns) {
          const ref = view.columnRefs[column];
          if (ref === undefined) throw new Error("Invalid column.");
          if (format === "general") formats.delete(ref);
          else formats.set(ref, format);
        }
      },
      get(view, column) {
        return (
          tables
            .get(tableKey(view.sheet, view.activeTable))
            ?.get(view.columnRefs[column]) || "general"
        );
      },
      retain(entries) {
        const keys = new Set(
          entries.map((entry) => tableKey(entry.sheet, entry.table)),
        );
        for (const key of tables.keys()) if (!keys.has(key)) tables.delete(key);
      },
    };
  }

  function formatCell(value, format) {
    if (format === "general" || typeof value !== "number") return String(value);
    if (!Object.hasOwn(formatters, format))
      throw new Error("Unsupported number format.");
    return formatters[format].format(value);
  }

  const api = { createColumnFormats, formatCell };
  if (typeof module !== "undefined") module.exports = api;
  else root.numberFormatting = api;
})(globalThis);
