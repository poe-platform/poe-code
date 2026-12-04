`office_formula_groupby.rs` extends the existing Rust grouping engine with
two-axis layout, source-row intersections, and relative denominators adapted
from Univer's `packages/engine-formula/src/functions/logical/grouping.ts` at
`b2d4af1a8284188a542896f4b9371cf13cae6adf` (Apache-2.0; LICENSE.Univer).
It reuses the native pivot keys, callback evaluator, allocation/work limits,
and dynamic array engine. GROUPBY retains its existing table sorting and
vertical callback semantics. PIVOTBY totals aggregate original source rows.

`tests/fixtures/excel-pivotby.xlsx` retains the original workbook, including
source formulas and formatting. Its JSON and XLSX reopening tests use the
application calculation budget for the complete workbook.
`tests/fixtures/excel-pivotby.json` records factual inputs and all 1,368 cached
result cells for the 21 PIVOTBY formulas in the publicly downloadable workbook:
https://cdn.ablebits.com/excel-tutorials-examples/excel-pivotby-examples.xlsx

Original SHA-256:
`12353e5a4fb64bf5393a9febf832445587a611ec8176cb16930b867770fa6c94`.
Input formulas use their original cached values to isolate the grouping
operation. Expected results are copied directly from the workbook and must
not be regenerated from either engine. Tests retain original formula spelling
and compare after calculation, JSON reopening, and XLSX reopening.
The workbook verifies corrections to Univer's inferred-header rule: multiple
grouping fields keep those headers hidden, while a list of aggregation
callbacks displays them.
