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
last-modified date, and worksheet list. Worksheet cells are initially displayed
as-is; existing Excel cell formatting is not imported.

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

Right-click a column header or selected cells and use **Number format** to
format every column in the selection, including non-adjacent columns. Choose
General, a number of decimal places, scientific notation or percent (where
`0.5` displays as `50%`). Formats apply to numeric values only; text, including
CSV values, is unchanged. Formatting is local to each sheet or derived table
while the viewer is open. It affects display only: sorting, calculations,
copies and exports use the original values.

![Illustration of the number-format menu applied to two selected columns](media/number-format-example.svg)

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

The left panel separates **Sheets** (from the file) from derived **Tables**.
Click **Add** next to Tables to create a result from the selected sheet or table
and reveal its operation editor. Select an existing table to edit its chain;
selecting a sheet hides the editor. Add row filters, column selections or pivots.
Steps can be expanded/collapsed, edited, disabled, moved up/down or removed.
Collapsed steps show the beginning of their expression (or pivot settings),
with the full description on hover; previews update as you edit.
Field labels and their inputs share one line. File information, Sheets and
Tables can each be collapsed independently.
**Source** and **Result** appear once, side by side, before the operations.
Each result table has its own ordered list of operations, all applied to that
single result. Choose a source and a unique, non-empty result name; the source
is retained, even if all operations are disabled or removed.
A single **Tables** list contains worksheets and derived
tables; **Original file** marks entries from the file, and derived entries
identify their original worksheet. Select a result to edit its operations.
An earlier result in that worksheet can also be the source of another result.
Steps run in order: a later step cannot use a column removed by an earlier step.
**Replay**, at the top of the table editor, executes the chain, updates the grid and
stores the chain in VS Code's workspace state. It recomputes results from their
sources without overwriting the loaded originals. Executed chains are restored when
the same file and sheet are reopened; unexecuted drafts are not persisted.
Each step has a small **Remove** button, including when collapsed.

**Save**, at the top of the sidebar, writes all tables and sheets currently
listed in the viewer to a new Excel workbook, with their displayed values,
headers and current sort order. It does not save unapplied edits or overwrite
the source file. Right-click a table or sheet and choose **Remove** to remove
it from the viewer and subsequent saves without changing the source file or
removing tables derived from it. These removals last until the viewer is closed.

Right-click a data cell and choose **Edit cell…** to change its value in the
viewer. Enter text in double quotes, a number, `true`, `false` or `null`.
Edits follow the clicked cell through sorting and are included in copies and
saved workbooks, without changing the source file. In-memory source edits
are used on Replay. Replaying asks for confirmation before replacing manual
edits to result tables. Cell edits are not persisted in processing JSON or
workspace state; use **Save** to keep their values in a new workbook.

Row filters have a single expression field, for example
`Units >= 10 AND Product != "Pen"`. Focus that field and click a grid column
header to insert its name at the cursor. Comparisons support `=`, `!=`, `>`,
`>=`, `<`, `<=`; combine them with `AND`, `OR`, `NOT` and parentheses (`&&`,
`||`, `!` and `==` are also accepted). Use `CONTAINS`, `STARTSWITH`, `ENDSWITH`
for text, and `IS EMPTY` / `IS NOT EMPTY` for empty cells (`NULL` is an alias
for `EMPTY`). Values are quoted text, numbers or `true`/`false`; column names
are case-sensitive. Quote names containing spaces or punctuation with
backticks; double an embedded backtick to escape it. Clicks do this for you.

Column selections also have one text field. Click headers to insert
comma-separated column names, or type them in the desired order:
`Product, Revenue`. `*` keeps all columns, `* EXCEPT Units, Active` excludes
columns, and `NONE` keeps none. Replay a selection before adding steps that
use its result columns.

**Replay** validates syntax and column references before
executing; invalid expressions leave the last valid grid unchanged.
Expressions are parsed by the extension, never executed as JavaScript.
Applied expressions store name-to-column bindings so projections or pivot
category reordering cannot silently retarget them. Ambiguous names can use
`col(0)` for a zero-based original column or `col("p:[1,30]")` for a generated
reference; clicking an ambiguous header inserts this explicit form.

Sorting happens after processing. Selection, copies, data exports and
statistics use the processed view. For filtered or projected tables, cell
references still point to the source; pivot tables have their own coordinates.
Processing does not modify the source file. Sorting is a view option, not a
saved processing step.

**Export pipeline** saves the draft to a separate JSON file without applying it;
**Load pipeline** applies a saved chain and stores it locally.
JSON can be edited in a regular text editor, not in the table editor.
Invalid chains report an error and leave the last valid grid unchanged.

```json
{
  "version": 4,
  "headers": { "columnNames": true, "rowLabels": false },
  "tables": [{ "source": "$source", "name": "filtered" }],
  "steps": [
    {
      "type": "filter",
      "enabled": true,
      "source": "filtered",
      "output": { "mode": "replace" },
      "expression": "Units >= 20"
    },
    {
      "type": "columns",
      "enabled": true,
      "source": "filtered",
      "output": { "mode": "replace" },
      "expression": "Product, Revenue"
    }
  ]
}
```

Original column references are zero-based **source** indices, unaffected by
previous projections. `$source` identifies the base table. Version 4 declares
each result and its source once in `tables`; steps update only their declared
result, never `$source`. Results are evaluated in declaration order, with
operations for each result in step order. Versions 1, 2 and 3 remain importable
and are migrated to version 4. Legacy branches retain their source snapshots;
intermediate result tables are retained when necessary to preserve those values.

The older structured filter (`column`, `operator`, `value`) and column
selection (`mode`, `columns`) forms remain supported in JSON.
A `keep` step also defines column order. Header settings are
part of the chain; the first row is excluded from filtering when used as
column names. The first column can be used as row labels only while it is
kept in the projection.

Filter operators are `eq`, `ne`, `gt`, `ge`, `lt`, `le`, `contains`,
`startsWith`, `endsWith`, `isEmpty` and `isNotEmpty`. Text comparisons are
case-sensitive. Numeric comparisons accept numeric text as in statistics;
boolean comparisons require booleans. Null and empty-string cells only match
the explicit empty/non-empty operators, not value comparisons (including
`ne`); `NOT` negates the predicate, so `NOT Units = 1` also includes empty
cells. Whitespace-only text is not an empty cell. Structured empty-cell filters have no
`value`; ordered comparisons require a number, and text filters require text.

The representation is independent of the UI and execution engine, to allow
future SQL or ONNX exporters. Those exporters are not implemented yet.

### Pivot

**Pivot** groups rows by zero or more columns and turns distinct values of
the pivot column into result columns. Choose a value column and an aggregation:
sum, mean, count, minimum or maximum. Sum, mean, minimum and maximum accept
numeric cells and numeric text, ignoring other values. Count counts non-empty
values. Missing group/category combinations are empty (`null`); a present
combination with no non-empty values has count zero. Category values retain
their types, so the number `1` and the text `"1"` are different columns.
Categories and groups appear in their first-seen order.

The pivot updates the chain's result table, leaving its source unchanged. Replay it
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
