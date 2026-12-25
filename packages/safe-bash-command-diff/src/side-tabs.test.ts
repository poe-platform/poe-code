import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diffutils 3.10 output in the C locale.
for (const buffered of [false, true]) {
  for (const [flags, changed, identical] of [
    [["-W12", "-t"], "a    |  c   \n", "a       a   \n"],
    [["-W24"], "a\t   |\tc\n", "a\t\ta\n"],
    [["-W12", "-t", "--tabsize=4"], "a    |  c   \n", "a       a   \n"],
    [["-W12", "--tabsize=4"], "a\t |\tc\n", "a\t\ta\n"],
    [["-W40", "-t"], "a       b          |  c       d\n", "a       b             a       b\n"],
  ] as const) {
    for (const common of [false, true]) {
      test(`side tab boundary ${flags.join(" ")}, buffered=${buffered}, common=${common}`, async () => {
        const result = await run("diff", ["-I", "NEVER_MATCH", "-y", ...flags, "left", "right"], {
          buffered, env: { LC_ALL: "C" }, files: { left: "a\tb\n", right: common ? "a\tb\n" : "c\td\n" },
        });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [common ? 0 : 1, common ? identical : changed, ""]);
      });
    }
  }
  for (const [input, output] of [
    ["a\t\bX\n", "a      X   |\tz\n"],
    ["a\tX\bY\n", "a\t   |\tz\n"],
    ["a\tX\b\bY\n", "a      Y   |\tz\n"],
    ["a\t\b\bY\n", "a      \bY\t   |\tz\n"],
  ] as const) {
    test(`backspace after clipped tab ${JSON.stringify(input)}, buffered=${buffered}`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W24", "left", "right"], {
        buffered, env: { LC_ALL: "C" }, files: { left: input, right: "z\n" },
      });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, output, ""]);
    });
  }
  test(`clipped expanded tabs count toward the output limit, buffered=${buffered}`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W12", "-t", "left", "right"], {
      buffered, files: { left: "a\tb\n", right: "c\td\n" }, options: { maxOutputBytes: 12 },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /output byte limit exceeded/u);
  });
}
