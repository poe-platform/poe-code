Sparkline rendering adapts the line/column positioning, missing-value handling,
and first/last/high/low/negative highlight precedence in LibreOffice's
`sc/source/ui/inc/SparklineRenderer.hxx` at
`06cbb383c9d837169809fbd96fd0a7b4b19a223d` (MPL-2.0; see LICENSE.LibreOffice).
The Rust implementation adds bounded workbook queries, shared scales, date
axes, finite geometry, and self-contained SVG output.

The highlight regression data/options come from XlsxWriter's
`xlsxwriter/test/worksheet/test_sparkline10.py` at
`238e935a6980b648f7d7d09832f52e6b0565c2e8`, Copyright (c) 2013–2026 John McNamara,
BSD-2-Clause (see LICENSE.XlsxWriter).

Sparkline creation and lifecycle regressions follow LibreOffice's
`sc/qa/unit/ucalc_sparkline.cxx` at
`94a89768afa24e0b0626e417d2b771331157071b` (MPL-2.0), including splitting a
rectangular data range into one sparkline per destination row or column.

Grouping, ungrouping, and group removal also follow the same LibreOffice test
file (`testUndoRedoGroupSparklines`, `testUndoRedoUngroupSparklines`, and
`testUndoRedoDeleteSparklineGroup`). Source ranges and cell values are retained.

`SPARKLINE` formula charts share this renderer for line, column and win/loss
geometry. Formula options follow the Google Sheets SPARKLINE documentation;
stacked horizontal bars and X-axis clipping are implemented natively in Rust.
