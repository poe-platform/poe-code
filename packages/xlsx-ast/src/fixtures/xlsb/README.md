These unencrypted BIFF12 workbooks are Apache POI test fixtures, licensed under
[Apache-2.0](LICENSE):

- `poi-date.xlsb`: https://github.com/apache/poi/blob/trunk/test-data/spreadsheet/date.xlsb
- `poi-hyperlink.xlsb`: https://github.com/apache/poi/blob/trunk/test-data/spreadsheet/hyperlink.xlsb
- `poi-sample.xlsb`: https://github.com/apache/poi/blob/trunk/test-data/spreadsheet/sample.xlsb

The sample includes three sheets, rich text, and the binary formula `SUM(B1:B9)`.
Tests compare exported cells with the independent SheetJS reader and mutate ZIP
members in memory to check malformed input, unsupported records and limits.
