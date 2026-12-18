import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { parseOptions } from "./options.js";

// GNU gzip 1.13 gzip.c: warn only when verbose || (!recursive && !quiet).
for (const [flags, warn, force] of [
  [[], true, false],
  [["-q"], false, false],
  [["-r"], false, false],
  [["-rq"], false, false],
  [["-rv"], true, false],
  [["-rvq"], false, false],
  [["-rqv"], true, false],
  [["-rf"], false, true],
] as const) {
  test(`gzip ${flags.join(" ")} preserves suffix skips and planner ownership`, async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/dir");
    await writeFuseFile(memory, "/dir/a.GZ", new Uint8Array([1]));
    await writeFuseFile(memory, "/dir/b", new Uint8Array([2]));
    let lookups = 0, forgets = 0;
    const warnings: Uint8Array[] = [];
    const context: CommandContext = {
      command: "gzip", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { warnings.push(bytes.slice()); } },
      fs: { ...memory,
        async lookup(...args) { const entry = await memory.lookup(...args); lookups++; return entry; },
        async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
        async open() { assert.fail("planning must not open payloads"); },
        async read() { assert.fail("planning must not read payloads"); },
        async destroy() { assert.fail("borrowed filesystem destroyed"); },
      },
    };
    const options = parseOptions("gzip", [...flags, "dir/a.GZ", "dir/b"]);
    if (options.recursive) options.operands = ["dir"];
    const plans = await planOperands(context, options);
    try {
      assert.deepEqual(plans.map(plan => plan.destination).sort(), force ? ["/dir/a.GZ.gz", "/dir/b.gz"] : ["/dir/b.gz"]);
      assert.equal(Buffer.concat(warnings).toString(), warn ? "gzip: dir/a.GZ already has .GZ suffix -- unchanged\n" : "");
      assert.equal(warnings.length, warn ? 1 : 0);
    } finally { await Promise.all(plans.map(plan => plan.release())); }
    assert.equal(lookups, forgets);
  });
}

test("recursive gzip closes an all-skipped directory without opening files or writing warnings", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/dir");
  await writeFuseFile(memory, "/dir/a.gz", new Uint8Array([1]));
  let lookups = 0, forgets = 0;
  const context: CommandContext = {
    command: "gzip", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected warning"); } },
    fs: { ...memory,
      async lookup(...args) { const entry = await memory.lookup(...args); lookups++; return entry; },
      async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
      async open() { assert.fail("skipped file opened"); },
      async read() { assert.fail("skipped file read"); },
      async destroy() { assert.fail("borrowed filesystem destroyed"); },
    },
  };
  assert.deepEqual(await planOperands(context, parseOptions("gzip", ["-r", "dir"])), []);
  assert.equal(lookups, forgets);
});
