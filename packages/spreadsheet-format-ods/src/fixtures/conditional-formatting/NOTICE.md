`cell-is.xlsx` is a synthetic workbook with numeric A1=5 and one cellIs /
greaterThan / bound 3 conditional rule, using a bold red (FFCC0000) font.

Direct ODS export was independently parsed with Python ElementTree and reopened
by hash-verified LibreOffice 24.2.7.2 on 2026-12-15. Its XLSX output retained A1,
the comparison, bound, bold red font and exact value 5. Native tools are used
only for manual verification, never by the unit tests.
