`regextest.xlsx` is the unchanged `xlsx/tests/calc_tests/TEXT/REGEX.xlsx`
from IronCalc commit `cbb40012a4e3a69a989058ce0e24e17438668522` (Apache-2.0):
https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/REGEX.xlsx

The REGEXTEST sheet independently supplies the input, live formulas, and Boolean
TRUE, TRUE, FALSE caches. Its sibling sheets are outside this regression's scope.
IronCalc's `base/src/test/text_functions/fn_regex.rs` at the same revision also
checks case-sensitive defaults and #VALUE! for an unclosed character class.

Microsoft documents the optional `case_sensitivity` argument (0/default sensitive,
1 insensitive), Boolean output and the PCRE2 flavor at:
https://support.microsoft.com/en-us/excel/functions/regextest-function

Unicode literal, dot, range, lookbehind and simple case-fold examples were also
cross-checked with ripgrep's PCRE2 matcher (`rg -P`). Unsupported PCRE constructs
remain explicit capability errors rather than fabricated Boolean results.
