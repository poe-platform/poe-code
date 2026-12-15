`minimal.xlsx` is a synthetic 13-cell workbook. A1:B2 is [1,-2;3,4],
D1:E2 is [5,6;-7,8], and J1:J5 contain SUMPRODUCT with two ranges,
a comparison multiplied by a range, one range, nested TRANSPOSE, and SUM.
Their independently calculated results are 4, 6, 6, 69, and 6.

Cache-free ODS exports were recalculated in LibreOffice 24.2.7.2 on
2026-12-15. The numeric workbook returned all five expected results.
A separate six-formula boundary workbook returned 6,0,0,0,0,#N/A for
numeric, Boolean, numeric-text, text, missing, and error inputs. Export
uses standard SUMPRODUCT with IF(ISLOGICAL(argument);0;argument) for
source arguments. Native ODF.SUMPRODUCT remains unguarded and retains
Boolean coercion. No native executable runs in unit tests.
