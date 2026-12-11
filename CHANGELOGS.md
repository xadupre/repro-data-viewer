# Changelogs

## Unreleased

- Report a clear error when an `.xlsx` file is not a ZIP archive instead of
  the cryptic JSZip "end of central directory" message.
- Add `PIVOT(...)` and `ADD_COLUMN(...)` SQL statements, SQL syntax
  highlighting, a **Syntax** help panel with examples, and a redesigned SQL
  panel and completion list with kind icons.
- Run the SQL of derived tables with SQLite in a C++ addon: sheets and tables
  are loaded in an in-memory database, statements must be read-only queries
  and intermediate names are temporary tables. **Run** or Ctrl+Enter executes
  the script, which is saved per table and restored on reopening.
- Store SQL scripts in a very hidden `_reprodataviewer_sql` sheet of saved
  workbooks and restore those tables when the file is opened.
- Replace the Filter, Columns and Pivot steps, Replay and pipeline load/export
  with a SQL input in a resizable panel below the grid, where `@` completes
  table, sheet and variable names and `table.column` references, and `name.`
  lists the columns of a table or variable, quoted when needed. Scripts are `name = <sql>`
  statements separated by `;`, shown with separator lines and validated (SQL is
  not executed yet).
- Add per-table processing chains with filters, column selections and pivots,
  safe text expressions, workspace persistence and JSON import/export.
- Separate sheets and derived tables in the sidebar, with one Source/Result
  pair per table and collapsible steps. Processing preserves source data.
- Allow cell edits in the viewer, removing displayed sheets or tables, and
  saving visible data to a new Excel workbook.

## 0.1.0

- [#1](https://github.com/xadupre/repro-data-viewer/pull/1): export a selection
  as a Markdown table or copy it as Markdown, rename the extension to
  ReproDataViewer, read JSON files, add CI
- Open `.xlsx` and `.csv` files in a virtualized grid viewer
- Select, copy and export ranges as CSV or Excel
- Sort rows by selected columns
- Histograms and correlation matrix on selected columns
