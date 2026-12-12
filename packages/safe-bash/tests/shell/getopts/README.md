# getopts tests

`scanner.test.ts` and `work.test.ts` cover the scanner and its work limits.
`native.test.ts` compares scanner results with recorded Bash 5.3 observations in
`evidence/scanner-facts.json`; it does not launch a native shell. The original
capture scripts and reports remain available in Git history.

`runtime/` exercises the builtin through Shell, including state, host integration,
cancellation and the intentional differences described in its README. Expected
native results are checked in alongside the tests.

Run this directory from the Safe Bash package with:

```sh
node --import tsx --test tests/shell/getopts/*.test.ts tests/shell/getopts/runtime/*.test.ts
```
