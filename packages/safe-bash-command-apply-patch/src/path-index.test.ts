import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { fixture } from "./helpers.test-support.js";
import { PathIndex } from "./path-index.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";

for (const shape of ["deep", "wide"]) test(`${shape} path indexing accounts for linear work and retained names`, async t => {
  const fs = await fixture();
  const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  }, settings({ limits: { maxWork: 100_000 } }));
  const step = work.step.bind(work), set = Map.prototype.set;
  let units = 0, names = 0, nodes = 0, previous = 0;
  t.mock.method(work, "step", (amount = 1) => { step(amount); units += amount; });
  t.mock.method(Map.prototype, "set", function(this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (typeof key === "string") { names += key.length; nodes++; }
    return set.call(this, key, value);
  });
  try {
    for (const size of [32, 64, 128]) {
      const path = shape === "deep" ? "/component".repeat(size) : "/" + "x".repeat(size * 9);
      units = 0; names = 0; nodes = 0;
      const index = new PathIndex(work);
      await index.add(path);
      assert.equal(await index.overlaps(path), true);
      assert.equal(await index.overlaps(path + "/child"), true);
      assert.equal(await index.overlaps(path + "sibling"), false);
      assert.equal(names, size * 9, "retain each component once, without full ancestor prefixes");
      assert.equal(nodes, shape === "deep" ? size : 1);
      assert.ok(units < path.length * 20, `${path.length} path units charged ${units}`);
      if (previous) assert.ok(units < previous * 2.1, `doubling path size grew work from ${previous} to ${units}`);
      previous = units;
    }
  } finally { work.close(); await fs.destroy(); }
});
