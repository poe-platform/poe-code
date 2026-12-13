The resize fixtures derive from Microsoft Excel's saved MAKEARRAY workbook in
[IronCalc](https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/LOGICAL/MAKEARRAY.xlsx)
(MIT licensed). The original SHA-256 is
`95f8a309e04e1a7f6e7302d51b50b184c5d33ccb220ab7e95ce81516fba6fadf`.

The dynamic fixture replaces the literal 3-by-3 dimensions with E1/E2 references
and adds both controls with value 3. The original XLDAPR metadata, A1 cell metadata
reference, and nine cached multiplication values are retained. The legacy fixture
removes only A1's `cm` attribute; its now-unreferenced metadata is unchanged.

Expected resized values follow row × column multiplication. Dynamic-array
resizing and blocked-spill errors follow Microsoft's documented
[spilled array behavior](https://support.microsoft.com/en-us/office/dynamic-array-formulas-and-spilled-array-behavior-205c6b06-03ba-4151-89a1-87a7eb36e531).
These expectations are not presented as a fresh Excel execution.

MIT License

Copyright 2023 EqualTo GmbH
Copyright 2023 - Present IronCalc contributors
Copyright 2026 - Present IronCalc GmbH

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
