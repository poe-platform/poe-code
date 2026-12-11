`checkbox-form-control.xlsx` is the Excel-authored LibreOffice interoperability
fixture `sc/qa/unit/data/xlsx/checkbox-form-control.xlsx` from LibreOffice/core,
revision `ea13a92b008ac0ae7806f4eccc605659261fed3b` (MPL-2.0).

Source: https://github.com/LibreOffice/core/blob/ea13a92b008ac0ae7806f4eccc605659261fed3b/sc/qa/unit/data/xlsx/checkbox-form-control.xlsx

`power-pivot-model.xlsx` is PBIXRay's `data/null_data_id.xlsx` fixture at revision
`c5da940b45d2806c8f8d3e109f0d1909117a7db0` ([MIT license](power-pivot-model.LICENSE)).
Its worksheet has no cells; its 122,880-byte embedded Power Pivot model contains
`TheTable` with 500 rows.

Source: https://github.com/Hugoberry/pbixray/blob/c5da940b45d2806c8f8d3e109f0d1909117a7db0/data/null_data_id.xlsx

`pivot-filter-revision.xlsx` is LibreOffice/core's
`sc/qa/unit/data/xlsx/pivot-table/PivotTableFormatsGrandTotal.xlsx` at revision
`8d2c7f9d472e7445b58f10df5fb1a365ebbb5573` (MPL-2.0). It contains an Excel
revision-tagged auto-filter, a live pivot and a static copy of the report.
SHA-256: `3c5efcd383bacbc80478feb8778b4534d9421ae034fe8f0b72af310b886be2e3`.

Source: https://github.com/LibreOffice/core/blob/8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/sc/qa/unit/data/xlsx/pivot-table/PivotTableFormatsGrandTotal.xlsx

`table-revision.xlsx` is LibreOffice/core's `sc/qa/unit/data/xlsx/Book1_custom.xlsx`
at revision `8d2c7f9d472e7445b58f10df5fb1a365ebbb5573` (MPL-2.0). It contains
Table1, revision annotations on the table, filter and columns, and a structured
SUBTOTAL formula. SHA-256: `04fab5c43604fc59a084c240960bc16b35b23357ced56047944559ab44273747`.

Source: https://github.com/LibreOffice/core/blob/8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/sc/qa/unit/data/xlsx/Book1_custom.xlsx

`vml-textbox-breaks.xlsx` is Apache POI's `test-data/spreadsheet/BrNotClosed.xlsx`
at revision `52401ba0d834014c098a60873f24022ee401df3f` (Apache-2.0).
It contains a nonprinting legacy button whose caption uses HTML `<br>` tags.
SHA-256: `94fbe64babf5be655fb8bf1d0866f7ac66f1ff50e1039b1ac8cf84289600521e`.

Source: https://github.com/apache/poi/blob/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/BrNotClosed.xlsx

`short-date.xlsx` is an original openpyxl 3.1.5 workbook containing the same
2024-01-02 date serial (45293) in A2 with built-in format 14 and B2 with the
explicit custom `yyyy-mm-dd` format. It exercises locale-dependent short-date
identity during XLSX saves.

`link-external-workbook-b.xlsx` is Apache POI's
`test-data/spreadsheet/link-external-workbook-b.xlsx` at revision
`d0aa8ad5e18dbf1e08021267a460bc9ade83a971` (Apache-2.0).
It contains an external-workbook formula cached as 30 and a minimal link record.

Source: https://github.com/apache/poi/blob/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/spreadsheet/link-external-workbook-b.xlsx

`rich-error-constant.xlsx` is reduced from the Excel-authored IronCalc
`xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/FILTER_ERRORS.xlsx` at revision
`cbb40012a4e3a69a989058ce0e24e17438668522` ([Apache-2.0 license](rich-error-constant.LICENSE)).
It retains only E1 (rich CALC) and J1 (ordinary VALUE), removes their formulas and
cell metadata flags, and removes the calculation chain and its package entries.
The original value metadata, rich-value parts and namespace declarations remain.

Source: https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/FILTER_ERRORS.xlsx
