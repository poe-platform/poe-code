Unless described as derived below, the XLSX workbooks in this directory are unchanged Excel comparison fixtures
from [XlsxWriter](https://github.com/jmcnamara/XlsxWriter), revision
`238e935a6980b648f7d7d09832f52e6b0565c2e8`, under
`xlsxwriter/test/comparison/xlsx_files/`.

Copyright 2013–2026 John McNamara. Distributed under XlsxWriter's BSD-2-Clause
license; see [the retained license](../../../src/commands/spreadsheet/LICENSE.XlsxWriter).

The native regression suite imports these files, retains the chart definitions
and workbook theme through JSON, edits their sources and anchors, and checks
exported values and properties. The numeric-cache rules follow XlsxWriter's
`xlsxwriter/chart.py::_write_num_cache` at the same revision.

Rendering regressions additionally use the unchanged `chart_area01.xlsx`,
`chart_doughnut01.xlsx`, `chart_scatter01.xlsx`, `chart_column02.xlsx` and
`chart_column03.xlsx` from the same revision and directory.

Chart-authoring tests port the corresponding XlsxWriter comparison cases,
including the unchanged `chart_bar09.xlsx` and `chart_bar10.xlsx` stacked-bar
fixtures. They compare Office XML, live SVG output, and Excel round trips.

Chart-inspector and title-editing tests additionally retain the original
`chart_bar06.xlsx` and `chart_bar07.xlsx` literal/linked title and axis cases.

Data-label regressions use the unchanged `chart_data_labels01.xlsx`–`15`,
`18`–`31`, and `48`–`54` cases from that revision. They cover supported plot
families, positions, text and number formats, custom or cell-linked labels,
deletions, point overrides, live edits and Excel round trips. Radar/stock labels
and advanced fill/text layout are not counted as supported rendering cases.

`hidden-order-share.xlsx` is reduced from `chart_data_labels11.xlsx`: its pie
series contains orders of 20, 30, and 950 units, with the last row hidden and
`plotVisOnly` enabled. LibreOffice renders the visible shares as 40% and 60%.

Legend editing uses the unchanged `chart_legend01.xlsx` and `03`–`07` comparison
cases, including hidden legends, top-right placement, overlays, fills and borders.

Series-color regressions use the unchanged `chart_format02`, `03`, `07`, `09`,
`17`, `21`, `chart_points01`, `03`–`06`, and `chart_gradient01` XLSX cases from
the same revision. Tests retain authored point/marker styling and verify colors
in native charts and legends. Gradient rendering remains incomplete.

Combined-chart regressions retain all eleven original `chart_combined01.xlsx`–
`11` workbooks. They exercise shared and secondary axes, column/line, bar/line,
area/column, column/scatter and overlaid doughnut/pie plots. Series geometry is
checked after live edits, JSON reopening and Excel export/reimport.

`chart_mixed_labels.xlsx` derives from `chart_data_labels28.xlsx` above. Only
the first custom label’s rich text in `xl/charts/chart1.xml` changes: mixed
fonts, sizes, colors and alpha, paragraph/list defaults, a field and line
breaks exercise run inheritance and layout. The other ZIP entries are unchanged.

`chart_decorated_labels.xlsx` derives from `chart_mixed_labels.xlsx`. Only
`xl/charts/chart1.xml` changes: custom runs add double and wavy underlines,
word-only underlines, strikethrough and explicit resets; the chart defaults add
dotted underlines for data labels, axes and legend text.

`testDataPointLabelCustomPos.xlsx`, `testTdf130032.xlsx`, `tdf134978.xlsx`, and
`testCustomPosDataLabels.xlsx` are unchanged LibreOffice workbooks from
`chart2/qa/extras/data/xlsx/`, revision
`d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a` (MPL-2.0;
[LICENSE.LibreOffice](../../../src/commands/spreadsheet/LICENSE.LibreOffice)).
The manual-label tests port their original coordinate assertions from
`chart2/qa/extras/chart2import2.cxx` and `chart2export2.cxx`, including bar, line,
and pie labels. The chart-relative offset calculation follows
`chart2/source/view/main/VDataSeries.cxx::getLabelPosition` at that revision.

`tdf146487-chart.xml` and `tdf146487-theme.xml` are unchanged chart and theme
parts extracted from LibreOffice `chart2/qa/extras/data/pptx/tdf146487.pptx` at
that revision. Its original `testTdf146487` documents why Office's custom label
width must override automatic wrapping. Width regressions retain all three
original fractions and restore source cells from the chart's caches. The
implementation follows `chart2/source/view/charttypes/PieChart.cxx` and
`oox/source/drawingml/chart/seriesconverter.cxx` at the same revision.

`chart_wrapped_labels.xlsx` derives from `chart_mixed_labels.xlsx`, adding only
an Office 2013 label-layout extension with a width of one quarter of the chart.
It covers mixed-font wrapping, live edits, JSON and Excel reopening.
