import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { parseOptions } from "./options.js";

// Zstandard v1.5.7 programs/zstd.1.md: -r, --filelist and output directory modes.
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/tree/sub", { recursive: true });
  await mkdirFusePath(fs, "/work/flat");
  await writeFuseFile(fs, "/work/tree/a", new Uint8Array([1]));
  await writeFuseFile(fs, "/work/tree/sub/b", new Uint8Array([2]));
  const context: CommandContext = { command: "zstd", args: [], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () { assert.fail("must not read stdin"); yield new Uint8Array(); })(),
    stdout: { async write() {} }, stderr: { async write() {} } };
  return context;
}

for (const mode of ["adjacent", "flat", "mirror"] as const) {
  test(`zstd recursively plans ${mode} destinations`, async () => {
    const context = await fixture();
    const flags = mode === "adjacent" ? [] : [`--output-dir-${mode}=${mode}`];
    const plans = await planOperands(context, parseOptions("zstd", ["-r", ...flags, "tree"]));
    try {
      assert.deepEqual(plans.map(plan => plan.destination).sort(), mode === "flat"
        ? ["/work/flat/a.zst", "/work/flat/b.zst"]
        : [`/work/${mode === "mirror" ? "mirror/" : ""}tree/a.zst`, `/work/${mode === "mirror" ? "mirror/" : ""}tree/sub/b.zst`]);
    } finally { await Promise.all(plans.map(plan => plan.release())); }
  });
}

test("zstd file lists append named files, accept CRLF and final lines, and keep spaces", async () => {
  const context = await fixture();
  await writeFuseFile(context.fs, "/work/with space", new Uint8Array([3]));
  await writeFuseFile(context.fs, "/work/list", new TextEncoder().encode("tree/a\r\n\nwith space"));
  const plans = await planOperands(context, parseOptions("zstd", ["tree/sub/b", "--filelist", "list"]));
  try { assert.deepEqual(plans.map(plan => plan.source), ["/work/tree/sub/b", "/work/tree/a", "/work/with space"]); }
  finally { await Promise.all(plans.map(plan => plan.release())); }
});

test("empty zstd file lists never select stdin", async () => {
  const context = await fixture();
  await writeFuseFile(context.fs, "/work/list", new Uint8Array());
  const plans = await planOperands(context, parseOptions("zstd", ["--filelist=list"]));
  assert.deepEqual(plans, []);
});

test("zstd mirror preserves absolute hierarchy and rejects parent traversal", async () => {
  const context = await fixture();
  const plans = await planOperands(context, parseOptions("zstd", ["--output-dir-mirror=mirror", "/work/tree/a"]));
  try { assert.equal(plans[0]?.destination, "/work/mirror/work/tree/a.zst"); }
  finally { await Promise.all(plans.map(plan => plan.release())); }
  await assert.rejects(planOperands(context, parseOptions("zstd", ["--output-dir-mirror=mirror", "../work/tree/a"])), /parent|\.\./);
});

test("zstd flat output retains the planner's collision protection", async () => {
  const context = await fixture();
  await writeFuseFile(context.fs, "/work/tree/sub/a", new Uint8Array([3]));
  await assert.rejects(planOperands(context, parseOptions("zstd", ["-fr", "--output-dir-flat=flat", "tree"])), /share a destination/);
});

test("existing gzip recursion and zstd single file destinations are unchanged", async () => {
  const context = await fixture();
  for (const [command, args, expected] of [
    ["gzip", ["-kr", "tree"], ["/work/tree/a.gz", "/work/tree/sub/b.gz"]],
    ["zstd", ["tree/a"], ["/work/tree/a.zst"]],
  ] as const) {
    const plans = await planOperands(context, parseOptions(command, args));
    try { assert.deepEqual(plans.map(plan => plan.destination).sort(), expected); }
    finally { await Promise.all(plans.map(plan => plan.release())); }
  }
});

test("recursive mirror snapshots inputs before creating an output tree inside them", async () => {
  const context = await fixture();
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/tree", { recursive: true });
  await writeFuseFile(fs, "/work/tree/a", new Uint8Array([1]));
  await mkdirFusePath(fs, "/work/tree/sub");
  await writeFuseFile(fs, "/work/tree/sub/b", new Uint8Array([2]));
  const plans = await planOperands({ ...context, fs }, parseOptions("zstd", ["-r", "--output-dir-mirror=tree/sub/out", "tree"]));
  try { assert.deepEqual(plans.map(plan => plan.source).sort(), ["/work/tree/a", "/work/tree/sub/b"]); }
  finally { await Promise.all(plans.map(plan => plan.release())); }
});
