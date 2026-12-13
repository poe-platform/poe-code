`text-boundary-excel.xlsx` is the unmodified Microsoft Excel reference workbook
[`TEXT/TEXTBEFORE_TEXTAFTER.xlsx`](https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/TEXTBEFORE_TEXTAFTER.xlsx)
from IronCalc commit `cbb40012a4e3a69a989058ce0e24e17438668522`.
SHA-256: `4dfaea426edbb51657a853c3090735cf0a4276fc581913e47f328a6cf51af863`.

`text-negative-instance.xlsx` reduces the negative fractional occurrence cases
G16/I16/G17/I17 and includes positive fractional and exact negative controls.
`text-terminal-boundary.xlsx` reduces the terminal-boundary cases G28:I31 and includes
controls with one physical delimiter in both search directions.
The expected results come from saved Excel caches, not a live Excel run.

`text-match-end-validation.xlsx` reduces the invalid match_end cases G39/I39/G40/I40
and includes valid 0/1 controls for both TEXTBEFORE and TEXTAFTER.

Licensed under [MIT](https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/LICENSE-MIT).

MIT License

Copyright 2023 EqualTo GmbH
Copyright 2023 - Present IronCalc contributors
Copyright 2026 - Present IronCalc GmbH

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
