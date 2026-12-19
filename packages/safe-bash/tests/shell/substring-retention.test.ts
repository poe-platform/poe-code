import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("small scalar substrings release discarded session records", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    const measurements = [];
    for (const mode of ["sync", "bounded", "unicode", "suffix"]) {
      const fields = [];
      const expected = id => (mode === "unicode" || mode === "suffix" ? "🙂" : "") + "measurement_record_" + id;
      const expression = mode === "suffix" ? "\${record: -23}" : "\${record:0:" + (mode === "unicode" ? 23 : 22) + "}";
      async function batch(length, copy) {
        for (let id = 100; id < 116; id++) {
          const { shell } = setup();
          try {
            const field = expected(id);
            const padding = "a".repeat(length);
            const result = await shell.exec("x=" + expression + "; unset record; say \\"$x\\"", {
              state: { cwd: "/", variables: {
                LC_ALL: "C.UTF-8",
                record: mode === "suffix" ? padding + field : field + padding,
              } },
              ...(mode === "bounded" ? { limits: { maxExpansionBytes: 2 * 1024 * 1024 } } : {}),
              onState(state) { fields.push(copy ? structuredClone({ x: state.variables.x }).x : state.variables.x); },
            });
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            assert.equal(result.stdout, field + "\\n");
          } finally { await shell.dispose(); }
        }
        await new Promise(resolve => setImmediate(resolve));
        global.gc();
        global.gc();
        return process.memoryUsage().heapUsed;
      }
      await batch(32, true);
      const control = await batch(512 * 1024, true);
      const retained = await batch(512 * 1024, false) - control;
      assert.deepEqual(fields, Array.from({ length: 48 }, (_, index) => expected(100 + index % 16)));
      measurements.push({ mode, retained });
    }
    assert.ok(measurements.every(({ retained }) => retained < 3 * 1024 * 1024), JSON.stringify(measurements));
  `], { stdio: "pipe" });
});
