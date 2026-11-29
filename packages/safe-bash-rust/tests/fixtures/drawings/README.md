# Drawing regression fixtures

Original XlsxWriter image and text-box comparison workbooks from commit `032be2e935ccc5cd1be4ba8711233c8ba5dcfbbb`:
https://github.com/jmcnamara/XlsxWriter/tree/032be2e935ccc5cd1be4ba8711233c8ba5dcfbbb/xlsxwriter/test/comparison/xlsx_files

Distributed under XlsxWriter's BSD-2-Clause license, reproduced in
`../../../src/commands/spreadsheet/LICENSE.XlsxWriter`. These unchanged inputs cover drawing relationship and
binary preservation through JSON, editing, worksheet copying and XLSX export.

Rendering checks also use the original image01, image02, image10 and image15 placement/size expectations, including offsets and custom row/column sizes from the matching upstream Python comparison tests. Image03–06 cover raster formats, stacking and mixed live charts.

The original textbox32 workbook and its comparison test cover a text box linked to Sheet2!A1. Text-link regression tests also cover sheet renames, row/column changes, deletion, namespace aliases, atomic failure, and unchanged JSON/XLSX bytes.

All original textbox01–43 workbooks are retained for the Rust text-box renderer.
Style and layout assertions use the matching upstream Python inputs: fill,
outline, font, wrapping, paragraph alignment and vertical text. Textbox27 also
covers a genuine chart-sheet tab; it must survive JSON and edited XLSX export.
