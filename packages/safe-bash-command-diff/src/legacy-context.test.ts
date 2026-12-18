import assert from "node:assert/strict";
import test from "node:test";
import { flags } from "./diff-options.js";
import { run } from "./helpers.test-support.js";

for (const selector of ["-p", "--show-c-function"]) {
  for (const width of [0, 1]) {
    for (const args of [[`-${width}`, selector], [selector, `-${width}`]]) {
      test(`legacy function context parser: ${args}`, () => {
        const actual = flags([...args, "left", "right"]);
        assert.equal(actual.format, "context");
        assert.equal(actual.context, width);
      });
    }
  }
}

test("legacy context retains defaults, explicit styles and safe integer clamping", () => {
  for (const selector of ["-p", "--show-c-function", "-u", "-c"]) {
    assert.equal(flags([selector, "left", "right"]).context, 3);
    assert.equal(flags(["-999999999999999999999", selector, "left", "right"]).context, Number.MAX_SAFE_INTEGER);
  }
  assert.equal(flags(["-1", "left", "right"]).format, "normal");
  assert.equal(flags(["-1", "-p", "--normal", "left", "right"]).format, "normal");
  for (const [selector, explicit] of [["-u", "-U"], ["-c", "-C"]] as const) {
    for (const width of [0, 1]) {
      for (const args of [[selector, `${explicit}${width}`], [`${explicit}${width}`, selector], [selector, `-${width}`], [`-${width}`, selector]]) {
        assert.equal(flags([...args, "left", "right"]).context, width, String(args));
      }
    }
    assert.throws(() => flags([`${explicit}0`, `${explicit}1`, "left", "right"]), /conflicting output style options/u);
  }
  assert.throws(() => flags(["-u", "-c", "left", "right"]), /conflicting output format options/u);
});

for (const buffered of [false, true]) {
  for (const width of [0, 1]) {
    test(`legacy function context output width ${width}, buffered=${buffered}`, async () => {
      const files = {
        left: "function()\n  before1\n  before2\n  before3\n  old\n  after1\n  after2\n  after3\n",
        right: "function()\n  before1\n  before2\n  before3\n  new\n  after1\n  after2\n  after3\n",
      };
      const expected = "*** OLD\n--- NEW\n*************** function()\n" + (width === 0
        ? "*** 5 ****\n!   old\n--- 5 ----\n!   new\n"
        : "*** 4,6 ****\n    before3\n!   old\n    after1\n--- 4,6 ----\n    before3\n!   new\n    after1\n");
      for (const args of [[`-C${width}`, "-p"], [`-${width}`, "-p"], ["-p", `-${width}`], [`-${width}`, "--show-c-function"], ["--show-c-function", `-${width}`]]) {
        const result = await run("diff", [...args, "-LOLD", "-LNEW", "left", "right"], { files, buffered });
        try {
          assert.equal(result.exitCode, 1, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, expected, String(args));
        } finally { await result.fs.destroy(); }
      }
    });
  }
}
