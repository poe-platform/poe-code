import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// GNU diffutils 3.12, LC_ALL=C.UTF-8: retain control bytes without display cells.
for (const route of ["indexed", "pattern", "buffered"]) {
  const options = { buffered: route === "buffered", env: { LC_ALL: "C.UTF-8" } };
  const args = ["-a", "--tabsize=3", "--label=left", "--label=right",
    ...(route === "indexed" ? [] : ["-I", "NEVER_MATCH"])];
  for (const [prefix, spaces] of [
    ["a\u001b", "  "], ["a\u0001", "  "], ["a\u007f", "  "],
    ["a\u0007", "  "], ["ab", " "], ["界", " "],
    ["\u001b[31m", "  "],
  ] as const) {
    const left = `${prefix}\tX\n`, right = `${prefix}Y\n`;
    for (const [format, expected] of [
      [[], `1c1\n< ${prefix}${spaces}X\n---\n> ${right}`],
      [["-U0"], `--- left\n+++ right\n@@ -1 +1 @@\n-${prefix}${spaces}X\n+${right}`],
      [["-y", "-W31"], `${prefix}${spaces}X${" ".repeat(prefix === "\u001b[31m" ? 8 : 11)}| ${right}`],
    ] as const) {
      test(`nonprinting output ${JSON.stringify(prefix)}, ${format}, ${route}`, async () => {
        const result = await run("diff", [...args, "-t", ...format, "left", "right"], {
          ...options, files: { left, right },
        });
        try {
          assert.equal(result.exitCode, 1, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, expected);
        } finally { await result.fs.destroy(); }
      });
    }
  }

  for (const control of ["\u001b", "\u0001", "\u007f"]) {
    test(`nonprinting side clipping ${JSON.stringify(control)}, ${route}`, async () => {
      const result = await run("diff", [...args, "-y", "-t", "-W19", "left", "right"], {
        ...options, files: { left: `12345678${control}9\n`, right: `87654321${control}0\n` },
      });
      try {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, `12345678${control} | 87654321${control}\n`);
      } finally { await result.fs.destroy(); }
    });

    // -E comparison uses its own column rules, independently of output width.
    for (const spaces of [1, 2]) {
      test(`nonprinting tab comparison ${JSON.stringify(control)}, spaces=${spaces}, ${route}`, async () => {
        const left = `a${control}\tX\n`, right = `a${control}${" ".repeat(spaces)}X\n`;
        const result = await run("diff", [...args, "-E", "left", "right"], {
          ...options, files: { left, right },
        });
        try {
          assert.equal(result.exitCode, spaces === 1 ? 0 : 1, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, spaces === 1 ? "" : `1c1\n< ${left}---\n> ${right}`);
          assert.equal(evalSyncDiff(undefined, ["-E", "--tabsize=3", "left", "right"],
            path => Buffer.from(path === "left" ? left : right)), spaces === 1 ? "" : undefined);
        } finally { await result.fs.destroy(); }
      });
    }
  }
}
