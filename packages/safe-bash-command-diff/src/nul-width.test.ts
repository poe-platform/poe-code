import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diffutils 3.12 behavior in C and C.UTF-8; 3.10 differs for -E.
for (const locale of ["C", "C.UTF-8"]) for (const route of ["indexed", "pattern", "buffered"]) {
  for (const [prefix, column] of [["\0", 0], ["a\0", 1], ["\u0007", 0], ["a", 1]] as const) {
    for (const tabsize of [4, 8]) {
      const args = ["-a", `--tabsize=${tabsize}`, "--label=left", "--label=right",
        ...(route === "indexed" ? [] : ["-I", "NEVER_MATCH"])];
      const options = { buffered: route === "buffered", env: { LC_ALL: locale } };
      const name = `${JSON.stringify(prefix)}, tabsize=${tabsize}, ${locale}, ${route}`;
      const left = `${prefix}\tX\n`;
      const expanded = `${prefix}${" ".repeat(tabsize - column)}X\n`;

      for (const equal of [true, false]) {
        test(`text tab comparison ${name}, equal=${equal}`, async () => {
          const right = `${prefix}${" ".repeat(tabsize - column - Number(!equal))}X\n`;
          const result = await run("diff", [...args, "-E", "left", "right"], {
            ...options, files: { left, right },
          });
          try {
            assert.equal(result.exitCode, equal ? 0 : 1, result.stderr);
            assert.equal(result.stdout, equal ? "" : `1c1\n< ${left}---\n> ${right}`);
            assert.equal(result.stderr, "");
          } finally { await result.fs.destroy(); }
        });
      }

      const right = `${prefix}${" ".repeat(tabsize - 1)}X\n`;
      for (const [format, expected] of [
        [[], `1c1\n< ${expanded}---\n> ${right}`],
        [["-U1"], `--- left\n+++ right\n@@ -1 +1 @@\n-${expanded}+${right}`],
        [["-y", "-W24"], `${expanded.slice(0, -1)}${" ".repeat(10 - tabsize)}|  ${right}`],
      ] as const) {
        test(`text expanded output ${format} ${name}`, async () => {
          const result = await run("diff", [...args, "-t", ...format, "left", "right"], {
            ...options, files: { left, right },
          });
          try {
            assert.equal(result.exitCode, 1, result.stderr);
            assert.equal(result.stdout, expected);
            assert.equal(result.stderr, "");
          } finally { await result.fs.destroy(); }
        });
      }
    }
  }
}
