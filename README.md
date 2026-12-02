# ReproDataViewer

A VS Code extension for opening Excel workbooks, CSV and JSON files in a
simple worksheet viewer.
It displays file metadata and sheet names, with resizable side-by-side panels
and a grid virtualized in both rows and columns, so only the visible cells are
rendered even for millions of rows.

Supported formats: `.xlsx`, `.csv` (UTF-8; comma, semicolon, tab or pipe
delimiter detected automatically) and `.json`. A JSON array of objects gives
one row per object and one column per key; nested objects are flattened into
dotted column names (`a.b`) and nested arrays are shown as JSON text. A JSON
key containing a dot or backslash is escaped (`\.` or `\\`) to distinguish it
from nested paths. An object whose values are all arrays gives one sheet per
key; sheet names that collide after normalization receive a numeric suffix.

## Install and run

Run `./install.sh` to install dependencies, build and package the extension,
and install it in VS Code. Alternatively, run `./start.sh [file-or-workspace]`
to launch a VS Code Extension Development Host. The optional argument can be
an Excel file to open immediately.

Requires Node.js 22.13+ in the 22.x series or Node.js 24+, npm, and the VS Code
Desktop `code` command.

## Use

Open an Excel file in VS Code. The extension opens it in ReproDataViewer by
default. CSV and JSON files keep opening in the text editor by default:
right-click a `.xlsx`, `.csv` or `.json` file in the Explorer and select
**Open in ReproDataViewer**. Choose a sheet from the left panel; drag the
divider to resize the panels. The left panel shows the file name, size,
last-modified date, and worksheet list. Worksheet cells are displayed as-is,
without formatting; CSV values are kept as text, exactly as written.

When the first row contains distinct text values, they are used as column
names; when the first column contains distinct text labels (for example with
an empty top-left cell, or next to numeric values), they are used as row names.
The cell references in the selection still match the original sheet. Use the
**First row as column names** and **First column as row names** checkboxes to
override the detection. Exports include the names of the selected cells.

Select a rectangular range of cells as in Excel: drag with the mouse, extend
with Shift+click or Shift+arrow keys, or press Ctrl+A to select the whole sheet.
Click a row number or a column letter to select whole rows or columns (drag or
Shift+click to select several), or use Shift+Space and Ctrl+Space; click `#`
to select everything.
Ctrl+click (Cmd+click on macOS) adds another range, for example non-adjacent
columns or rows; Ctrl+click a selected row or column again to remove it.
Several ranges must cover the same rows (they are combined as columns) or the
same columns (combined as rows).
Ctrl+C copies the selection as tab-separated values; Escape clears it.
Right-click the selection to copy it or export it as a CSV file or an Excel
workbook or a Markdown table. **Copy as Markdown** copies the selection, with
its names, as a Markdown table.

**Sort ascending/descending by selected columns** in the right-click menu sorts
the rows of the sheet by the selected columns, in the order they were
selected (the first one is the primary key). Numbers come before text, text is
compared naturally and case-insensitively (`item 2` before `item 10`), and
empty cells always come last. Sorted column headers show ▲/▼ with their
priority; **Clear sort** restores the original order. Sorting only changes the
view, never the file; copies, exports and statistics follow the sorted order.

The right-click menu also computes statistics on the selected cells, one
variable per column:

- **Histogram**: count, mean, standard deviation and a histogram (Sturges'
  rule) for each column.
- **Correlation matrix**: Pearson correlations between the selected columns,
  computed on the rows where both values are numeric.

Non-numeric cells are ignored; numeric text such as `1,5` or `12%` is
converted to numbers.

## Processing pipelines

The **Processing** section in the left panel builds a reusable chain for each
file and worksheet. Add row filters, steps that keep/exclude columns, or
pivots.
Each step selects a source table and either updates it or creates another
named table. Created tables appear under **Tables** in the left panel, and
later steps can use any table already created. Each step can be edited,
disabled, moved up/down or removed. Steps run in order: a later step cannot
use a table not yet created or a column removed from its source table.
**Apply and save locally** updates the grid and stores the chain in VS Code's
workspace state. Applied chains are restored when the same file and sheet
are reopened in that workspace; unapplied drafts are not persisted.
**Reset steps** clears the draft; apply it to restore all rows and columns.

Sorting happens after processing. Selection, copies, data exports and
statistics use the processed view. For filtered or projected tables, cell
references still point to the source; pivot tables have their own coordinates.
Processing does not modify the source file. Sorting is a view option, not a
saved processing step.

**Edit JSON** exposes the same versioned representation. After editing,
**Use JSON in editor** validates the draft and updates the forms without
changing the grid; **Apply and save locally** can also apply JSON directly.
**Save JSON** saves the draft to a separate file without applying it;
**Load JSON** applies a saved chain and stores it locally.
Invalid chains report an error and leave the last valid grid unchanged.

```json
{
  "version": 3,
  "headers": { "columnNames": true, "rowLabels": false },
  "steps": [
    {
      "type": "filter",
      "enabled": true,
      "source": "$source",
      "output": { "mode": "create", "name": "filtered" },
      "column": 1,
      "operator": "ge",
      "value": 20
    },
    {
      "type": "columns",
      "enabled": true,
      "source": "filtered",
      "output": { "mode": "replace" },
      "mode": "keep",
      "columns": [0, 2]
    }
  ]
}
```

Original column references are zero-based **source** indices, unaffected by
previous projections. `$source` identifies the base table; `replace` updates that
step's selected table without modifying the source file, while `create`
branches into a uniquely named table and leaves the selected table unchanged.
The branch reflects its source at that step; later edits to either table do
not affect the other. Version 1 and 2 JSON pipelines remain importable and are
migrated to version 3.

A `keep` step also defines column order. Header settings are
part of the chain; the first row is excluded from filtering when used as
column names. The first column can be used as row labels only while it is
kept in the projection.

Filter operators are `eq`, `ne`, `gt`, `ge`, `lt`, `le`, `contains`,
`startsWith`, `endsWith`, `isEmpty` and `isNotEmpty`. Text comparisons are
case-sensitive. Numeric comparisons accept numeric text as in statistics;
boolean comparisons require booleans. Null and empty-string cells only match
the explicit empty/non-empty operators, not value comparisons (including
`ne`). Whitespace-only text is not an empty cell. Empty-cell filters have no
`value`; ordered comparisons require a number, and text filters require text.

The representation is independent of the UI and execution engine, to allow
future SQL or ONNX exporters. Those exporters are not implemented yet.

### Pivot

**Add pivot** groups rows by zero or more columns and turns distinct values of
the pivot column into result columns. Choose a value column and an aggregation:
sum, mean, count, minimum or maximum. Sum, mean, minimum and maximum accept
numeric cells and numeric text, ignoring other values. Count counts non-empty
values. Missing group/category combinations are empty (`null`); a present
combination with no non-empty values has count zero. Category values retain
their types, so the number `1` and the text `"1"` are different columns.
Categories and groups appear in their first-seen order.

The pivot can update its source table or create a separate table. Apply it
before adding a step that uses its generated columns. Pivot columns have
stable, typed identifiers in the JSON rather than positional indices; if a
referenced category disappears, the pipeline reports an error instead of
using another column. Pivoted tables always have their own header row, and
row labels are not automatically hidden. Selection references refer to pivot
rows, not individual source rows. Pivot results are materialized in memory;
results exceeding 20 million cells are rejected.

## Development

```sh
npm ci
npm test
npm run lint
npm run package
```

## License

[MIT](LICENSE)
