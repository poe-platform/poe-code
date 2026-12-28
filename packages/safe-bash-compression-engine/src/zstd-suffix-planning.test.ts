import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { parseOptions } from "./options.js";

// Zstandard 1.5.7 fileio.c: suffixList and FIO_determineDstName.
for (const mode of ["adjacent", "flat", "mirror"] as const) {
  test(`zstd derives supported suffixes in ${mode} output mode`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work/tree", { recursive: true });
    await mkdirFusePath(fs, "/work/flat");
    const suffixes = [".zst", ".zstd", ".gz", ".xz", ".lzma", ".tzst", ".tgz", ".txz"];
    const operands = suffixes.map((suffix, index) => `tree/report${index}${suffix}`);
    for (const operand of operands) await writeFuseFile(fs, `/work/${operand}`, new Uint8Array([1]));
    const context: CommandContext = {
      command: "zstd", args: [], cwd: "/work", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    const flags = mode === "adjacent" ? [] : [`--output-dir-${mode}=${mode}`];
    const plans = await planOperands(context, parseOptions("zstd", ["-d", ...flags, ...operands]));
    try {
      const directory = mode === "adjacent" ? "tree" : mode === "flat" ? "flat" : "mirror/tree";
      assert.deepEqual(plans.map(plan => plan.destination), suffixes.map((suffix, index) =>
        `/work/${directory}/report${index}${[".tzst", ".tgz", ".txz"].includes(suffix) ? ".tar" : ""}`));
    } finally { await Promise.all(plans.map(plan => plan.release())); }
  });
}
