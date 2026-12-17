import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { parseOptions } from "./options.js";

async function fixture(first: string, second = "") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array([1]));
  await writeFuseFile(fs, "/list", new TextEncoder().encode(first));
  await writeFuseFile(fs, "/second", new TextEncoder().encode(second));
  const controller = new AbortController();
  const context: CommandContext = { command: "zstd", args: [], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} } };
  const options = parseOptions("zstd", ["--train", "-c", "--filelist=list"]);
  return { fs, context, controller, options };
}

for (const mixed of [false, true]) {
  test(`oversized training rejects during planning with ${mixed ? "mixed argv and multiple lists" : "one list"}`, async () => {
    const { fs, context, options } = await fixture("a\n".repeat(mixed ? 32768 : 65537), "a\n".repeat(32768));
    if (mixed) { options.operands.push("a"); options.zstdFileLists!.push("second"); }
    let lookups = 0;
    const lookup = fs.lookup.bind(fs);
    fs.lookup = (...args) => { lookups++; return lookup(...args); };
    try {
      await assert.rejects(async () => {
        const plans = await planOperands(context, options);
        await Promise.all(plans.map(plan => plan.release()));
      }, /dictionary training exceeds 65536 samples/);
      assert.equal(lookups, 65537 + (mixed ? 2 : 1));
    } finally { await fs.destroy(); }
  });
}

for (const tail of ["missing", "directory", "nul", "utf8", "abort", "cleanup"] as const) {
  test(`oversized training preserves late ${tail} error precedence`, async () => {
    const { fs, context, options, controller } = await fixture("a\n".repeat(65537) + (tail === "missing" || tail === "directory" ? tail : ""));
    if (tail === "directory") await mkdirFusePath(fs, "/directory");
    if (tail === "nul" || tail === "utf8") {
      await writeFuseFile(fs, "/second", tail === "nul" ? new Uint8Array([0]) : new Uint8Array([255]));
      options.zstdFileLists!.push("second");
    }
    const lookup = fs.lookup.bind(fs);
    let lookups = 0;
    fs.lookup = async (...args) => {
      const result = await lookup(...args);
      if (++lookups === 65538 && tail === "abort") controller.abort(new Error("late cancellation"));
      return result;
    };
    const forget = fs.forget.bind(fs);
    fs.forget = async (...args) => {
      await forget(...args);
      if (tail === "cleanup" && lookups === 65538) throw new Error("late cleanup failure");
    };
    const expected = { missing: /ENOENT/, directory: /regular/, nul: /null byte/,
      utf8: /encoded|encoding|UTF/i, abort: /late cancellation/, cleanup: /late cleanup failure/ }[tail];
    try {
      await assert.rejects(async () => {
        const plans = await planOperands(context, options);
        await Promise.all(plans.map(plan => plan.release()));
      }, expected);
    } finally { await fs.destroy(); }
  });
}

for (const mode of ["boundary", "recursive", "filtered", "callback"] as const) {
  test(`training preserves ${mode} planning`, async () => {
    const { fs, context, options } = await fixture((mode === "recursive" ? "directory\n" : mode === "filtered" ? "skip.zst\n" : "a\n").repeat(mode === "boundary" ? 65536 : 65537));
    if (mode === "recursive") { await mkdirFusePath(fs, "/directory"); await writeFuseFile(fs, "/directory/b", new Uint8Array([1])); options.recursive = true; }
    if (mode === "filtered") options.excludeCompressed = true;
    const plans = await planOperands(context, options, mode === "callback" ? async error => { throw error; } : undefined);
    try { assert.equal(plans.length, { boundary: 65536, recursive: 1, filtered: 0, callback: 65537 }[mode]); }
    finally { await Promise.all(plans.map(plan => plan.release())); await fs.destroy(); }
  });
}
