# Deleted sheet-reference fixture

`sheet-reference-deleted.xlsx` is an unchanged copy of
`xlsx/tests/calc_tests/SHEET_REFERENCE_DELETED.xlsx` from
[IronCalc](https://github.com/ironcalc/IronCalc/tree/cbb40012a4e3a69a989058ce0e24e17438668522),
commit `cbb40012a4e3a69a989058ce0e24e17438668522`, licensed under Apache-2.0.
Its Excel caches in `Sheet1!B2:B15` provide independent expected results for
qualified deleted references, error handling, arithmetic, aggregates, and bare
`#REF!` controls. Tests remove the formula caches before recalculation and perform
XLSX round-trips in memory.
