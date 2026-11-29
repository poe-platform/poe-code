The unchanged `button*.xlsx` files are Excel comparison fixtures from
[XlsxWriter](https://github.com/jmcnamara/XlsxWriter), revision
`238e935a6980b648f7d7d09832f52e6b0565c2e8`, under
`xlsxwriter/test/comparison/xlsx_files/`.

Copyright 2013–2026 John McNamara. BSD-2-Clause; see
[the retained license](../../../src/commands/spreadsheet/LICENSE.XlsxWriter).

The Rust tests port these button comparison cases, including multiple sheets,
multiple buttons, custom macro names, offsets, alternative text, and mixed
buttons/comments. They verify JSON persistence, edited exports, comment removal
and worksheet operations. Macro assignments are preserved as data, never run.
