# INDIRECT conversion fixtures

These synthetic XLSX workbooks contain only small numeric cells and formulas.
`minimal.xlsx` covers default A1, explicit A1 and R1C1, with SUM as a control.
`quoted-sheets.xlsx` covers apostrophes, emoji, Japanese text, spaces, cell-like
and dotted sheet names, and global and sheet-scoped names.

The expected values in `indirect-export.test.ts` were independently verified
with LibreOffice 24.2.7.2. Both the original XLSX files and exported ODS files
were recalculated after removing formula caches. A native LibreOffice-authored
ODS control also preserved all six minimal cells and four formulas.
