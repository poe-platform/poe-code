`regex.xlsx` is the unchanged public Excel workbook from IronCalc:
https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/REGEX.xlsx

Copyright IronCalc contributors; Apache-2.0. Its REGEXEXTRACT sheet contains Excel-cached first and all-match results for `LonelyPlanet`.

`regexextract-first.xlsx` and `regexextract-all.xlsx` are supplied minimal reproductions of those formulas, with result caches removed. The latter declares a horizontal G1:H1 array.

Function contract (return modes 0/1/2, case sensitivity 0/1, text result types, PCRE2 patterns):
https://support.microsoft.com/en-us/office/regexextract-function-4b96c140-9205-4b6e-9fbe-6aa9e783ff57

No-match error examples:
https://exceljet.net/functions/regexextract-function
