import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function fixture(t: TestContext, size = 4096n, allocatedBytes: bigint | null = 1024n) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/input");
  await writeFuseFile(fs, "/input/a", new Uint8Array());
  const lookup = fs.lookup.bind(fs);
  const lookups = t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const attr = { ...entry.attr, size };
    if (allocatedBytes === null) Reflect.deleteProperty(attr, "allocatedBytes");
    else attr.allocatedBytes = allocatedBytes;
    return { ...entry, attr };
  });
  const forget = t.mock.method(fs, "forget");
  t.mock.method(fs, "open", async () => assert.fail("formatting allocation must not open file contents"));
  let live = 0, peak = 0;
  async function run(format: string, options: Partial<CommandContext> = {}) {
    let stdout = "", stderr = "";
    try {
      const result = await createFindCommand().execute({
        command: "find", args: ["/input", "-mindepth", "1", "-printf", format], cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
        stdout: { async write(bytes) { assert.ok(bytes.length <= 4096); stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        ...options,
      });
      return { ...result, stdout, stderr };
    } finally {
      assert.equal(live, 0);
      assert.equal(forget.mock.callCount(), lookups.mock.callCount());
    }
  }
  return { run, get peak() { return peak; } };
}

// GNU findutils 4.9.0 Size Directives: allocated blocks round upward;
// sparseness is allocation / logical size, printed with %g (six digits by default).
for (const [name, size, allocated, expected] of [
  ["sparse", 4096n, 1024n, "2 1 0.25"],
  ["dense", 4096n, 4096n, "8 4 1"],
  ["fully sparse", 4096n, 0n, "0 0 0"],
  ["partial block", 4096n, 513n, "2 1 0.125244"],
  ["partial kilobyte", 4096n, 1025n, "3 2 0.250244"],
  ["allocation exceeds size", 1n, 4096n, "8 4 4096"],
  ["empty", 0n, 0n, "0 0 1"],
  ["allocated empty", 0n, 512n, "1 1 inf"],
  ["tiny ratio", 100000000n, 512n, "1 1 5.12e-06"],
  ["large ratio", 1n, 1000000n, "1954 977 1e+06"],
  ["large block counts", 9223372036854775807n, 9223372036854775807n, "18014398509481984 9007199254740992 1"],
] as const) {
  test(`printf allocation: ${name}`, async t => {
    const { run } = await fixture(t, size, allocated);
    assert.deepEqual(await run("%b %k %S %s %f\\n"), {
      exitCode: 0, stdout: `${expected} ${size} a\n`, stderr: "",
    });
  });
}

for (const directive of ["b", "k", "S"]) {
  test(`printf %${directive} reports unavailable allocation`, async t => {
    const { run } = await fixture(t, 4096n, null);
    const result = await run(`%${directive}`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("allocatedBytes unavailable"), result.stderr);
  });
}

test("printf allocation keeps block string formats and floating-point flags distinct", async t => {
  const { run } = await fixture(t);
  assert.deepEqual(await run("%05b|%-4k|%.0b|%8.2S|%+08.2S|%#.6S|%.0S|%-8S"), {
    exitCode: 0, stdout: "    2|1   ||    0.25|+0000.25|0.250000|0.2|0.25    ", stderr: "",
  });
  assert.equal((await run("%.2147483647S")).stdout, "0.25");
});

for (const failure of ["sink", "cancel", "work limit"] as const) {
  test(`printf allocation bounds padding and releases resources on ${failure}`, async t => {
    const state = await fixture(t);
    const controller = new AbortController();
    const reason = new Error("stop allocation output");
    let writes = 0;
    const result = state.run("%#2147483647.2147483647S", {
      signal: controller.signal,
      checkBudget() { if (failure === "work limit" && writes) throw reason; },
      stdout: { async write(bytes) {
        assert.ok(bytes.length <= 4096);
        writes++;
        if (failure === "cancel") controller.abort(reason);
        else if (failure === "sink") throw reason;
      } },
    });
    if (failure !== "sink") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, 1);
    assert.equal(writes, 1);
    assert.ok(state.peak < 65536);
  });
}

for (const [size, allocated, format, expected] of [
  [10n, 1n, "%.60S", "0.1000000000000000055511151231257827021181583404541015625"],
  [8n, 3n, "%.2S|%#.5S", "0.38|0.37500"],
  [10n, 9999996n, "%S|%#.3S", "1e+06|1.00e+06"],
  [1000000n, 1n, "%#.3S|%+012S", "1.00e-06|+0000001e-06"],
  [1n, 0n, "%#.3S|%+05.0S", "0.00|+0000"],
  [0n, 1n, "%+08S|%-8S", "    +inf|inf     "],
] as const) {
  test(`printf sparseness rounds and pads ${allocated}/${size} with ${format}`, async t => {
    const { run } = await fixture(t, size, allocated);
    assert.deepEqual(await run(format), { exitCode: 0, stdout: expected, stderr: "" });
  });
}

for (const format of ["%2147483648b", "%.2147483648k", "%#.2147483648S"]) {
  test(`printf allocation rejects unbounded fields before traversal: ${format}`, async t => {
    const { run } = await fixture(t);
    const result = await run(format);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("exceeds 2147483647"), result.stderr);
  });
}
