import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { PathLookup } from "../../src/shell/path-lookup.js";

for (const batched of [false, true]) {
  test(`cached PATH misses avoid per-candidate promises in a ${batched ? "batch" : "single-name scan"}`, async context => {
    const counts: number[] = [];
    const names = Array.from({ length: 10 }, (_, index) => `absent${index}`);
    const probe = batched ? `command -v ${names.join(" ")}` : names.map(name => `command -v ${name}`).join("; ");
    for (const width of [1, 24]) {
      const fs = createMemoryFuseFileSystem();
      const lookup = context.mock.method(fs, "lookup");
      const shell = new Shell({ fs, env: { PATH: Array.from({ length: width }, (_, index) => `/missing${index}`).join(":") } });
      const samples: number[] = [];
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      try {
        for (const repeats of [1, 9]) {
          promises = 0;
          const before = lookup.mock.callCount();
          hook.enable();
          const result = await shell.exec(`for i in {1..${repeats}}; do ${probe}; done`);
          hook.disable();
          samples.push(promises);
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "");
          assert.equal(lookup.mock.callCount() - before, width * names.length);
        }
        counts.push(samples[1]! - samples[0]!);
      } finally { hook.disable(); await shell.dispose(); }
    }
    context.diagnostic(`warm repeat promises at 1 and 24 directories: ${counts.join(", ")}`);
    assert.ok(counts[1]! - counts[0]! < 128, `cached candidates added ${counts[1]! - counts[0]!} promises`);
  });
}

test("cached PATH misses still count toward the component limit", async context => {
  const fs = createMemoryFuseFileSystem();
  const lookup = context.mock.method(fs, "lookup");
  const shell = new Shell({ fs, env: { PATH: Array(65).fill("/missing").join(":") } });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("command -v absent", { limits: { maxPathComponents: 64 } }),
    error => error instanceof ShellLimitError && error.limit === "maxPathComponents");
  assert.equal(lookup.mock.callCount(), 1);
});

test("cached PATH scans yield for cancellation", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { PATH: Array(2048).fill("/missing").join(":") } });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "cached PATH scan" });
  const hasMiss = PathLookup.prototype.hasMiss;
  let hits = 0;
  let timer: NodeJS.Immediate | undefined;
  context.mock.method(PathLookup.prototype, "hasMiss", function (this: PathLookup, path: string) {
    const missed = hasMiss.call(this, path);
    if (missed && ++hits === 1) timer = setImmediate(() => controller.abort(reason));
    return missed;
  });
  try {
    await assert.rejects(shell.exec("command -v absent", { signal: controller.signal }), error => error === reason);
    assert.ok(hits > 0 && hits < 2047, `cancelled after ${hits} cached candidates`);
  } finally { clearImmediate(timer); }
});
