import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diffutils 3.10 output, including the original control bytes.
for (const buffered of [false, true]) {
  for (const locale of ["C", "C.UTF-8"]) {
    for (const control of ["", "\u0007", "\f", "\v"]) {
      for (const expand of [false, true]) {
        test(`side-by-side zero-width ${JSON.stringify(control)} (${locale}, buffered=${buffered}, expand=${expand})`, async () => {
          const result = await run("diff", ["-I", "NEVER_MATCH", "-y", ...(expand ? ["-W19", "-t"] : ["-W15"]), "left", "right"], {
            buffered, env: { LC_ALL: locale },
            files: { left: `start\na${control}b\nend\n`, right: "start\nac\nend\n" },
          });
          assert.equal(result.exitCode, 1);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, expand
            ? `start      start\na${control}b       | ac\nend        end\n`
            : `start\tstart\na${control}b    |\tac\nend\tend\n`);
        });
      }
    }
  }
  for (const control of ["\u0007", "\f", "\v"]) {
    test(`side-by-side controls preserve tab stops and clipping (${JSON.stringify(control)}, buffered=${buffered})`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W19", "-t", "--tabsize=4", "left", "right"], {
        buffered,
        files: { left: `a${control}b\tXYZ\n12345678${control}9\n`, right: `xy${control}z\tWXYZ123\n87654321${control}0\n` },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `a${control}b  XYZ  | xy${control}z WXYZ\n12345678${control} | 87654321${control}\n`);
    });
  }
}
