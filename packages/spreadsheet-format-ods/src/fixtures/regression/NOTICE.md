`minimal.xlsx` is a synthetic, independently constructed XLSX workbook. Its
numeric series are x = [-2,-1,0,1,2], y = x + 10 + 3*[1,-2,2,-2,1], and
x = [0,1,2,3,4], y = 8*2^x. H1:H7 contain LINEST, TREND, GROWTH, STEYX,
LOGEST, SLOPE and INTERCEPT calls. The expected results are respectively
11, 13, 256, sqrt(42), 10, 1 and 10.

`controls.json` records internal formulas, their OpenFormula serialization and
independent LibreOffice 24.2.7.2 results. All 19 controls and all 27 cells of the
minimal workbook were checked in LibreOffice with no formula caches on
2026-12-15. Controls cover omitted predictors, omitted boolean arguments,
intercept suppression, statistics dimensions, row/column prediction shapes,
multiple predictors and STEYX arrays. LibreOffice returns #VALUE! for STEYX
with only two points; Excel's evaluator uses #DIV/0! for this invalid input.
No error-code translation is applied to the standard OpenFormula call.

Native Gnumeric TREND/GROWTH evaluation defaults implicit predictors to a
column; OpenFormula and Excel preserve the known-y orientation. Export leaves
native calls intact and does not use Gnumeric recalculation as the oracle for
those shape controls. No native executable runs in unit tests.
