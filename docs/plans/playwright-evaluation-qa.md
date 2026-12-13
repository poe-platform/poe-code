# Playwright evaluation QA

Run manually when changing browser evaluation, using the package's pinned Chromium and Cloudflare adapters. This is optional QA, not a CI or release gate.

1. Open a local HTML page with a button whose ID is `one`.
2. Exercise `eval` in default, `--json`, and `--raw` modes with a number, an object, an async result, Unicode, `undefined`, and `element => element.id` targeting `#one`. Check returned values and the output format.
3. Check a missing target, invalid syntax, a rejected promise, a cyclic object, and an unsupported value. Errors must retain the documented output format.
4. Save a small object with `--filename=answer.json` and read it back. An oversized result or cancellation must leave no output file.
5. Cancel a pending evaluation, then close the session. Confirm the browser session is retired and a new session works. For the Cloudflare adapter, also check that the old session is absent from its session list.

If a reference command reveals a regression, retain a small recorded input/output case in the owning package's tests. Do not add live reference-command comparisons or generated source-hash reports to the test suite. Remove temporary browsers, files, and local servers after checking.
