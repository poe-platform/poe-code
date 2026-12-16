import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diff behavior in the C locale: both POSIX forms match 'a'.
for (const buffered of [false, true]) {
  for (const bracket of ["[[.a.]]", "[[=a=]]", "[a]"]) {
    test(`ignore matching lines with ${bracket}, buffered=${buffered}`, async () => {
      for (const [right, expected] of [
        ["aa\n", [0, "", ""]],
        ["b\n", [1, "1c1\n< a\n---\n> b\n", ""]],
      ] as const) {
        const result = await run("diff", ["-I", `^${bracket}*$`, "left", "right"], {
          files: { left: "a\n", right }, env: { LC_ALL: "C" }, buffered,
        });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], expected);
      }
    });

    test(`function context with ${bracket}, buffered=${buffered}`, async () => {
      const result = await run("diff", ["-U0", "-L", "left", "-L", "right", "-F", `^${bracket}`, "left", "right"], {
        files: { left: "a function\nb not a function\n1\n", right: "a function\nb not a function\n2\n" },
        env: { LC_ALL: "C" }, buffered,
      });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "--- left\n+++ right\n@@ -3 +3 @@ a function\n-1\n+2\n", ""]);
    });
  }
}
