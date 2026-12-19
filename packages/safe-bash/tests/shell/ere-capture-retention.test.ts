import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("saved regex captures release discarded records in a live session", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    async function heap() {
      await new Promise(setImmediate);
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    const measurements = [];
    for (const mode of ["in-place", "staged", "native", "unicode"]) {
      const key = mode === "unicode" ? "é🙂measurement_record" : "measurement_record";
      const pattern = mode === "native" ? "^([a-z_]+):.*$" : "^([^:]+):";
      const values = mode === "native" ? [key] : [key + ":", key];
      const captures = mode === "native" ? '"\${BASH_REMATCH[1]}"' : '"\${BASH_REMATCH[0]}" "\${BASH_REMATCH[1]}"';
      const literals = values.map(value => '"' + value + '"').join(" ");
      const samples = [];
      for (const keep of [false, true]) {
        const { shell } = setup();
        const session = shell.createSession();
        try {
          await session.exec("rows=(); LC_ALL=C.UTF-8");
          const start = await heap();
          for (let i = 0; i < 24; i++) {
            const result = await session.exec('IFS= read -r row; ' +
              (mode === "staged" ? '[[ seed =~ (seed) ]]; export BASH_REMATCH; ' : '[[ seed =~ (seed) ]]; ') +
              '[[ $row =~ ' + pattern + ' ]] && rows+=(' +
              (keep ? captures : literals) + '); unset row BASH_REMATCH',
              { stdin: key + ':' + 'a'.repeat(256 * 1024) + '\\n' });
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
          }
          samples.push(await heap() - start);
          const result = await session.exec('args "\${rows[@]}"');
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.deepEqual(JSON.parse(result.stdout), Array.from({ length: 24 }, () => values).flat());
        } finally { await session.dispose(); await shell.dispose(); }
      }
      measurements.push({ mode, retained: samples[1] - samples[0] });
    }
    assert.ok(measurements.every(({ retained }) => retained < 2 * 1024 * 1024), JSON.stringify(measurements));
  `], { stdio: "pipe" });
});

for (const exported of [false, true]) for (const unicode of [false, true]) {
  test(`captures preserve whole matches, Unicode and unmatched groups (exported=${exported}, unicode=${unicode})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const key = unicode ? "é🙂measurement_record" : "measurement_record";
    const result = await shell.exec(`
      IFS= read -r row
      ${exported ? "[[ seed =~ (seed) ]]; export BASH_REMATCH" : "[[ seed =~ (seed) ]]"}
      [[ $row =~ ^([^:]+):(missing)? ]]
      saved=("\${BASH_REMATCH[@]}")
      unset row BASH_REMATCH
      args "\${saved[@]}"
    `, { stdin: key + ":" + "a".repeat(8192) + "\n", env: { LC_ALL: "C.UTF-8" } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [key + ":", key, ""]);
  });
}
