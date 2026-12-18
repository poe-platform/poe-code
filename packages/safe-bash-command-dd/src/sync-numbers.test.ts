import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "./helpers.js";
import { parseDd } from "./options.js";
import { evalSyncDd } from "./sync.js";

const input = new TextEncoder().encode("a");

for (const value of ["9223372036854775808", "4611686018427387904x2", "9007199254740992K", "9".repeat(10000)]) {
  test(`sync dd declines overflowing operands (${value.slice(0, 24)}) before file access`, () => {
    for (const name of ["count", "skip", "iseek", "seek", "oseek", "bs", "ibs", "obs", "cbs"]) {
      const args = [`${name}=${value}`, "status=none"];
      assert.throws(() => parseDd(args), /Value too large/);
      for (const files of [[], ["if=/input"], ["of=/output"], ["of=/dev/null"]]) {
        let reads = 0;
        let writes = 0;
        const result = evalSyncDd(input, [...files, ...args],
          () => { reads++; return input; },
          () => { writes++; return true; });
        assert.equal(reads, 0, name);
        assert.equal(writes, 0, name);
        assert.equal(result, undefined, name);
      }
    }
  });
}

test("sync dd preserves signed 64-bit boundary counts and skips", () => {
  for (const value of ["9223372036854775807", "9223372036854775807x1", "0".repeat(10000) + "9223372036854775807"]) {
    for (const name of ["count", "skip", "iseek", "seek", "oseek"] as const) {
      const args = [`${name}=${value}`, "status=none"];
      const plan = parseDd(args);
      assert.ok(typeof plan !== "string");
      const field = name === "iseek" ? "skip" : name === "oseek" ? "seek" : name;
      assert.equal(plan[field], 9223372036854775807n);
      assert.equal(evalSyncDd(input, args), field === "count" ? "a" : field === "skip" ? "" : undefined);
    }
  }
});

test("sync dd matches zero products and defers zero multiplier warnings", () => {
  for (const value of ["9223372036854775808x0", "00x9223372036854775808", "00x1Q", "0x9223372036854775808", "9".repeat(10000) + "x0"]) {
    for (const name of ["count", "skip", "iseek", "seek", "oseek"] as const) {
      const args = [`${name}=${value}`, "status=none"];
      const plan = parseDd(args);
      assert.ok(typeof plan !== "string");
      assert.equal(plan[name === "iseek" ? "skip" : name === "oseek" ? "seek" : name], 0n);
      assert.equal(evalSyncDd(input, args), plan.warnings.length ? undefined : name === "count" ? "" : "a");
    }
  }
});

test("dd rejects overflow without truncating output after synchronous fallback", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const existing = new TextEncoder().encode("keep");
    await writeFuseFile(fs, "/output", existing);
    const args = ["count=9223372036854775808", "status=none", "of=/output"];
    assert.equal(evalSyncDd(input, args), undefined);
    const result = await run(args, input, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Value too large/);
    assert.equal(result.stdout.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/output"), existing);
  } finally {
    await fs.destroy();
  }
});
