import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded with GNU diffutils 3.10, LC_ALL=C; reference tools never run in tests.
const files = { left: "same\nold\n", right: "same\nnew\n" };
for (const buffered of [false, true]) {
  for (const [args, stdout, stderr = ""] of [
    [["-u", "--palette=hd=35:ln=33:de=34:ad=36"], "\x1b[35m--- old\x1b[0m\n\x1b[35m+++ new\x1b[0m\n\x1b[33m@@ -1,2 +1,2 @@\x1b[0m\n same\n\x1b[34m-old\x1b[0m\n\x1b[36m+new\x1b[0m\n"],
    [["--pal", "lc=<:rc=>:rs=R:de=34:ad=35:ln=36:ec=unused"], "<36>2c2<R>\n<34>< old<R>\n---\n<35>> new<R>\n"],
    [["--palette=de=34::de=35:ad=:"], "\x1b[36m2c2\x1b[0m\n\x1b[35m< old\x1b[0m\n---\n\x1b[m> new\x1b[0m\n"],
    [["--palette=de=3\\064:ad=3\\x35"], "\x1b[36m2c2\x1b[0m\n\x1b[34m< old\x1b[0m\n---\n\x1b[35m> new\x1b[0m\n"],
    [["--palette=de=34", "--palette=ad=35"], "\x1b[36m2c2\x1b[0m\n\x1b[31m< old\x1b[0m\n---\n\x1b[35m> new\x1b[0m\n"],
    [["--palette=invalid"], "2c2\n< old\n---\n> new\n", "diff: unparsable value for --palette\n"],
    [["--palette=xx=1"], "2c2\n< old\n---\n> new\n", "diff: unrecognized prefix: xx\ndiff: unparsable value for --palette\n"],
    [["--palette=invalid", "--color=never"], "2c2\n< old\n---\n> new\n"],
  ] as const) {
    test(`palette ${args} (buffered=${buffered})`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", "--color=always", ...args, "-Lold", "-Lnew", "left", "right"], { buffered, files });
      try {
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, stdout, stderr]);
      } finally { await result.fs.destroy(); }
    });
  }
  test(`side-by-side palette (buffered=${buffered})`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "-ytW11", "--color=always", "--palette=de=34:ad=35:rs=0", "left", "right"], {
      buffered, files: { left: "old\nsame\n", right: "same\nnew\n" },
    });
    try { assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "\x1b[34mold  <\n\x1b[0msame   same\n\x1b[35m     > new\n\x1b[0m", ""]); }
    finally { await result.fs.destroy(); }
  });
  test(`custom color bytes count toward output limits (buffered=${buffered})`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "--color=always", `--palette=de=${"1;".repeat(100)}`, "left", "right"], {
      buffered, files, options: { maxOutputBytes: 100 },
    });
    try {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /output byte limit exceeded/u);
    } finally { await result.fs.destroy(); }
  });
}
