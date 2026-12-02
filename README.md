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

## Development

```sh
npm ci
npm test
npm run lint
npm run package
```

## License

[MIT](LICENSE)
