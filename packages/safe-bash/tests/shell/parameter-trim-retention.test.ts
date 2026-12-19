import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("small wildcard trims release discarded session records", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    const measurements = [];
    const fields = [];
    const { shell } = setup();
    try {
      for (const mode of ["sync", "bounded", "unicode"]) {
        for (const operator of ["##", "%%"]) {
          const prefix = operator.startsWith("#");
          const field = mode === "unicode" ? "🙂é保存".repeat(4) : "y".repeat(16);
          const expression = "\${row" + operator + (prefix ? "*/" : "/*") + "}";
          async function batch(size, copy) {
            for (let index = 0; index < 16; index++) {
              const padding = "a".repeat(size);
              const result = await shell.exec('x=' + expression + '; unset row', {
                state: { cwd: "/", variables: { row: prefix ? padding + "/" + field : field + "/" + padding } },
                ...(mode === "bounded" ? { limits: { maxExpansionBytes: 16 * 1024 * 1024 } } : {}),
                onState(state) {
                  assert.equal(state.variables.row, undefined);
                  assert.equal(state.variables.x, field);
                  fields.push(copy ? structuredClone({ x: state.variables.x }).x : state.variables.x);
                },
              });
              assert.equal(result.exitCode, 0, result.stderr);
              assert.equal(result.stderr, "");
            }
            await new Promise(setImmediate);
            global.gc();
            global.gc();
            return process.memoryUsage().heapUsed;
          }
          await batch(32, true);
          const control = await batch(512 * 1024, true);
          const retained = await batch(512 * 1024, false) - control;
          measurements.push({ mode, operator, retained });
          assert.deepEqual(fields.splice(0), Array(48).fill(field));
        }
      }
      assert.ok(measurements.every(({ retained }) => retained < 3 * 1024 * 1024), JSON.stringify(measurements));
    } finally { await shell.dispose(); }
  `], { stdio: "pipe" });
});

for (const bounded of [false, true]) {
  test(`trimming large records preserves fields and unmatched values (bounded=${bounded})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const padding = "a".repeat(8192);
    for (const field of ["y".repeat(16), "🙂é保存".repeat(4), ""]) {
      const result = await shell.exec('args "${row#*/}" "${row##*/}" "${row%/*}" "${row%%/*}" "${row##*missing}" "${row#x}" "${row##*}"', {
        state: { cwd: "/", variables: { row: padding + "/middle/" + field } },
        ...(bounded ? { limits: { maxExpansionBytes: 128 * 1024 } } : {}),
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), ["middle/" + field, field, padding + "/middle", padding, padding + "/middle/" + field, padding + "/middle/" + field, ""]);
    }
  });
}
