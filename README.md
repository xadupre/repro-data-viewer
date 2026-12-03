# ReproDataViewer

![ReproDataViewer logo](media/icon.png)

A VS Code extension for exploring Excel, CSV and JSON files, including large
worksheets.

![ReproDataViewer showing the sidebar, a derived table and its SQL](media/viewer.png)

## What you can do

- Browse virtualized sheets, select and sort data, and format numeric columns.
- Copy or export selections to CSV, Excel or Markdown.
- Compute histograms and correlations.
- Create reusable tables with SQL, calculated columns and pivots.
- Edit cells and save the visible tables to a new workbook.

Changes are made in the viewer, not to the source file. Existing Excel cell
formatting and table metadata are not imported; numeric formats affect display
only.

## Install and open

Requires Node.js 22.13+ in the 22.x series or Node.js 24+, npm, and VS Code
Desktop.

Run `./install.sh` to build and install the extension, or `./start.sh` to launch
a VS Code Extension Development Host. The installer removes the previous
`xadupre.reproducible-data-viewer` extension after installing its replacement.
If you install the VSIX manually, uninstall that older extension to avoid
duplicate menu entries, then reload VS Code.

Excel files open in ReproDataViewer by default. For CSV or JSON, right-click the
file in the Explorer and select **Open in ReproDataViewer**.

## Getting started

1. Select a sheet in the left panel and use the header options above the grid.
2. Select cells or columns; right-click for formatting, sorting, statistics and
   export options.
3. Use **Add** under **Tables** to create a derived table, then write
   `name = <sql>` statements separated by `;` in the resizable panel below the
   grid. `PIVOT(source, index, columns, values[, aggregate])` and
   `ADD_COLUMN(source, new_column, formula)` complement SQLite queries, and
   **Syntax** shows the syntax with examples. Type `@` to insert a table,
   sheet, variable, function or `table.column`, and `name.` to list the columns
   of a table, sheet or earlier variable. **Run** (Ctrl+Enter)
   executes them with SQLite over all visible sheets and tables; the table is
   the result of the last statement.

   For example, with a `Sales` sheet:

   ```sql
   -- Filter sales, calculate revenue, and sort the result
   emea = SELECT * FROM Sales
          WHERE Region = 'EMEA';
   priced = ADD_COLUMN(emea, Revenue, Units * "Unit price");
   result = SELECT * FROM priced
            ORDER BY Revenue DESC
   ```

4. **Save** writes the visible tables to a new workbook. SQL scripts are kept
   in a very hidden sheet, so Excel still opens the file and the viewer restores
   the SQL tables when it is opened again.

## Development

SQL runs in a C++ Node addon (`native/`) built with CMake through
`cmake-js`; it statically links the SQLite amalgamation downloaded at configure
time. The addon uses the bundled Node-API headers rather than downloading
runtime-specific headers. A C++17 compiler and CMake 3.20+ are required.

```sh
npm ci
npm run build:native
npm test
npm run lint
npm run package
```

## License

[MIT](LICENSE)
