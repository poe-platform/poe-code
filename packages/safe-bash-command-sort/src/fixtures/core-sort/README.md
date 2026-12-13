# GNU sort recording

`native.json` contains 35 GNU coreutils 9.7 observations. The tests replay their
input bytes at chunk widths 1 and 1024 and compare stdout, stderr, and exit status
without running GNU sort.

To record intentionally from the repository root, point `COREUTILS_ORACLE_ROOT`
at the directory containing GNU coreutils 9.7's `sort` executable:

```sh
COREUTILS_ORACLE_ROOT=/path/to/coreutils-9.7/src \
  node packages/safe-bash-command-sort/src/fixtures/core-sort/capture.mjs
```

The recorder creates `native.json` beside itself using `flag: "wx"`, so it
refuses to overwrite an existing fixture. Move the previous fixture aside before
an intentional recapture, then review the generated diff.
