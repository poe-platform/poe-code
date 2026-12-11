# Reusable LAMBDA fixtures

`lambda-reusable-excel.xlsx` is an unchanged copy of
`xlsx/tests/calc_tests/LOGICAL/LAMBDA.xlsx` from
[IronCalc](https://github.com/ironcalc/IronCalc/tree/cbb40012a4e3a69a989058ce0e24e17438668522),
commit `cbb40012a4e3a69a989058ce0e24e17438668522`, licensed under Apache-2.0.
Its Excel caches provide independent expected results for immediate, workbook-named,
and LET-bound LAMBDA calls.

`lambda-named.xlsx` and `lambda-let.xlsx` are reduced input workbooks with formula
caches removed. They exercise repeated calls, cell arguments, and unchanged
arithmetic controls. Tests write and reopen output workbooks in memory.
