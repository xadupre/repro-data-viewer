# Changelogs

## Unreleased

- Add editable, ordered row-filter and column-selection pipelines in the left
  panel, with visual and JSON editors, local workspace persistence, and
  explicit JSON save/load.
- Let each step update a chosen table or create a named derived table.
- Add pivot steps with sum, mean, count, minimum and maximum aggregations.

## 0.1.0

- [#1](https://github.com/xadupre/repro-data-viewer/pull/1): export a selection
  as a Markdown table or copy it as Markdown, rename the extension to
  ReproDataViewer, read JSON files, add CI
- Open `.xlsx` and `.csv` files in a virtualized grid viewer
- Select, copy and export ranges as CSV or Excel
- Sort rows by selected columns
- Histograms and correlation matrix on selected columns
