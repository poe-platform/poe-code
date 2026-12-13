`exp-excel.xlsx` is the unmodified `EXP_SIGN.xlsx` saved by Microsoft Excel
16.0300 in IronCalc commit `cbb40012a4e3a69a989058ce0e24e17438668522`:
https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/EXP_SIGN.xlsx

SHA-256: `38d69e293cd5dedab11b540b948ea9393f0b1478b45c1e0ea74a319e4b0409a7`.
Its original worksheet XML records A44 = -745, B44 = EXP(A44), cached B44 = 0.
IronCalc is distributed under the MIT license.

`exp-zero-branch.xlsx` is a generated six-formula reduction: EXP(-745), a
zero-dependent IF, ERROR.TYPE of division by that result, and EXP controls at
-746, 0 and 710. Its cached expectations are derived from the original Excel
result and documented error semantics; they are not a separate Excel capture.
SHA-256: `10321db4b662332edc68ecee1c43f88da2972478e81b25f003261541d498cc66`.

The boundary controls in `exp-underflow-xlsx.test.ts` follow Microsoft's published
numeric contract: underflow produces zero, and denormalized numbers are not
implemented. The lower normal binary64 bound is 2^-1022. Adjacent inputs around
its logarithm check that normal results retain their precision while subnormal
EXP results become zero:
https://learn.microsoft.com/en-us/troubleshoot/microsoft-365-apps/excel/floating-point-arithmetic-inaccurate-result

No live Excel boundary run is claimed. LibreOffice 24.2.7.2 instead preserved
subnormals on a separate cache-free boundary workbook, so it is not an Excel
oracle here. Native/Gnumeric EXP remains on the captured glibc arithmetic
profile, including EXP(-745) = 4.9406564584124654e-324.
