The four XLSX workbooks in this directory are unchanged Excel comparison fixtures
from [XlsxWriter](https://github.com/jmcnamara/XlsxWriter), revision
`238e935a6980b648f7d7d09832f52e6b0565c2e8`, under
`xlsxwriter/test/comparison/xlsx_files/`.

Copyright 2013–2026 John McNamara. Distributed under XlsxWriter's BSD-2-Clause
license; see [the retained license](../../../src/commands/spreadsheet/LICENSE.XlsxWriter).

The native regression suite imports these files, retains the chart definitions
and workbook theme through JSON, edits their sources and anchors, and checks
exported values and properties. The numeric-cache rules follow XlsxWriter's
`xlsxwriter/chart.py::_write_num_cache` at the same revision.
