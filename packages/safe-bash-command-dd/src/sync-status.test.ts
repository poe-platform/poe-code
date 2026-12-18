import assert from "node:assert/strict";
import test from "node:test";
import { parseDd } from "./options.js";
import { evalSyncDd } from "./sync.js";

const input = new TextEncoder().encode("a");

for (const status of ["bad", "", "bad,none", "none,", ",none"]) {
  test(`sync dd rejects earlier invalid status ${JSON.stringify(status)} before file access`, () => {
    const args = [`status=${status}`, "status=none"];
    assert.throws(() => parseDd(args), { message: status.includes("bad")
      ? "invalid status level: 'bad'" : "invalid status level: ''" });
    for (const files of [[], ["if=/input"], ["of=/output"]]) {
      let reads = 0;
      let writes = 0;
      const result = evalSyncDd(input, [...files, ...args],
        () => { reads++; return input; },
        () => { writes++; return true; });
      assert.equal(reads, 0);
      assert.equal(writes, 0);
      assert.equal(result, undefined);
    }
  });
}

for (const status of ["none", "noxfer", "progress", "noxfer,progress"]) {
  test(`sync dd accepts valid status ${status} followed by none`, () => {
    const args = [`status=${status}`, "status=none"];
    const plan = parseDd(args);
    assert.ok(typeof plan !== "string");
    assert.equal(plan.status, "none");
    assert.equal(evalSyncDd(input, args), "a");
  });
}
