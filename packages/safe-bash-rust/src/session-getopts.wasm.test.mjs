import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

for (const [setup, probe, expected, cursor] of [
  ["set -- -abc; getopts abc flag", "getopts abc flag; printf '%s|%s\\n' \"$flag\" \"$OPTIND\"", "b|1\n", { index: 1, active: { argument: 0, offset: 2 } }],
  ["getopts abc flag -abc", "getopts abc flag -abc; printf '%s|%s\\n' \"$flag\" \"$OPTIND\"", "b|1\n", { index: 1, active: { argument: 0, offset: 2 } }],
  ["set -- -a -b; getopts ab flag", "getopts ab flag; printf '%s|%s\\n' \"$flag\" \"$OPTIND\"", "b|3\n", { index: 2 }],
  ["set -- -ab '雪 café $(touch /replayed)'; getopts ab: flag", "getopts ab: flag; printf '%s|%s|%s\\n' \"$flag\" \"$OPTIND\" \"$OPTARG\"", "b|3|雪 café $(touch /replayed)\n", { index: 1, active: { argument: 0, offset: 2 } }],
  ["set -- -abc; getopts abc flag; OPTIND=1", "getopts abc flag; printf '%s|%s\\n' \"$flag\" \"$OPTIND\"", "a|1\n", { index: 0 }],
]) {
  test(`getopts continues across next-turn and cold JSON restore: ${setup}`, async () => {
    const original = createRustWasmBash({ cwd: "/", forceNative: true });
    const cold = createRustWasmBash({ cwd: "/", forceNative: true });
    const prepare = `label='雪 café $(touch /replayed)'; printf setup >> /setup-count; ${setup}`;
    const check = `${probe}; printf '%s\\n' "$label"; test ! -e /replayed`;
    try {
      const continuous = await original.exec(`${prepare}\n${check}`);
      assert.deepEqual([continuous.exitCode, continuous.stdout, continuous.stderr],
        [0, `${expected}雪 café $(touch /replayed)\n`, ""]);
      const session = original.createSession();
      assert.equal((await session.exec(prepare)).exitCode, 0);
      const snapshot = JSON.parse(JSON.stringify(session.state));
      const restored = cold.createSession(snapshot);
      for (const result of [await session.exec(check), await restored.exec(check)]) {
        assert.deepEqual([result.exitCode, result.stdout, result.stderr],
          [continuous.exitCode, continuous.stdout, continuous.stderr]);
      }
      assert.deepEqual(snapshot.getopts, cursor);
      assert.equal(snapshot.variables.label, "雪 café $(touch /replayed)");
      assert.equal((await original.exec("cat /setup-count")).stdout, "setupsetup");
      assert.equal((await cold.exec("test ! -e /setup-count")).exitCode, 0);
      for (const resumed of [session, restored]) {
        assert.equal((await resumed.exec("OPTIND=1; getopts abc flag -abc; echo \"$flag|$OPTIND\"")).stdout, "a|1\n");
        assert.equal((await resumed.exec("getopts abc flag -abc; echo \"$flag|$OPTIND\"")).stdout, "b|1\n");
        assert.equal((await resumed.exec("getopts abc flag -abc; echo \"$flag|$OPTIND\"")).stdout, "c|2\n");
        assert.equal((await resumed.exec("getopts abc flag -abc; echo \"$?|$flag|$OPTIND\"")).stdout, "1|?|2\n");
      }
    } finally {
      await original.dispose();
      await cold.dispose();
    }
  });
}
