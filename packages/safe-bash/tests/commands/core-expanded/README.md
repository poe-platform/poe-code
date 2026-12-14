# Core command regressions

`regressions.test.ts` replays recorded GNU coreutils 9.7 `wc` and `realpath`
results from `native.json`. The tests check chunked input, column width,
C/POSIX character counts and relative paths, using the inputs in `vectors.ts`.
They also check errors, cancellation and unchanged input files.

The tests read the recording directly and do not invoke host reference tools.
The recording retains the original tool versions and executable hashes.

References:
- https://raw.githubusercontent.com/coreutils/coreutils/v9.7/src/wc.c
- https://raw.githubusercontent.com/coreutils/coreutils/v9.7/src/realpath.c
