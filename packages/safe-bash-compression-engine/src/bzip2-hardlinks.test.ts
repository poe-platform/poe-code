import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, linkFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext, FuseFileSystem } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { createOptionsParser, formats, profiles, parseOptions } from "./options.js";
import { DecodedBudget } from "./stream.js";
import { evalSyncCompression } from "./sync.js";

const input = new TextEncoder().encode("hello\n");
const archive = evalSyncCompression("bzip2", input, ["-c"])!;
function context(fs: FuseFileSystem): CommandContext {
  return { command: "bzip2", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
}

// bzip2 1.0.8 refuses multiply linked file-to-file input even when -k retains it.
for (const flags of [[], ["-k"], ["-d"], ["-dk"]]) {
  test(`bzip2 ${flags.join(" ")} refuses hardlinks before opening or publishing`, async t => {
    const memory = createMemoryFuseFileSystem();
    t.after(() => memory.destroy());
    const decompress = flags.some(flag => flag.includes("d"));
    const source = decompress ? "/input.bz2" : "/input";
    const destination = decompress ? "/input" : "/input.bz2";
    const contents = decompress ? archive : input;
    await writeFuseFile(memory, source, contents);
    await linkFusePath(memory, source, "/other");
    const before = await statFusePath(memory, source);
    const ctx = context({ ...memory,
      async open() { assert.fail("refused input was opened"); },
      async publish() { assert.fail("refused output was published"); },
      async unlink() { assert.fail("refused input was removed"); },
    });
    await assert.rejects(planOperands(ctx, parseOptions("bzip2", [...flags, source])), {
      code: "EINVAL", message: `EINVAL: input has multiple links (use -f) '${source}'`,
    });
    for (const name of [source, "/other"]) {
      assert.deepEqual(await readFuseFile(memory, name), contents);
      const after = await statFusePath(memory, name);
      for (const key of ["ino", "nlink", "mtimeNs", "ctimeNs", "revision"] as const) assert.equal(after[key], before[key]);
    }
    await assert.rejects(statFusePath(memory, destination), { code: "ENOENT" });
  });
}

for (const flag of ["-kf", "-dkf", "-c", "-dc", "-t"]) {
  test(`bzip2 ${flag} reads hardlinks and retains both names`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const options = parseOptions("bzip2", [flag, flag.includes("d") || flag === "-t" ? "/input.bz2" : "/input"]);
    const source = options.operands[0]!;
    const contents = options.decompress ? archive : input;
    await writeFuseFile(fs, source, contents);
    await linkFusePath(fs, source, "/other");
    const before = await statFusePath(fs, source);
    const output: Uint8Array[] = [];
    const ctx = { ...context(fs), stdout: { async write(chunk: Uint8Array) { output.push(chunk); } } };
    const [plan] = await planOperands(ctx, options);
    await runOperand(ctx, plan!, options, new DecodedBudget());
    if (options.test) assert.equal(output.length, 0);
    else {
      const result = options.stdout ? Buffer.concat(output) : await readFuseFile(fs, plan!.destination!);
      assert.deepEqual(Buffer.from(options.decompress ? result : evalSyncCompression("bzip2", result, ["-dc"])!), Buffer.from(input));
    }
    for (const name of [source, "/other"]) {
      assert.deepEqual(await readFuseFile(fs, name), contents);
      const after = await statFusePath(fs, name);
      for (const key of ["ino", "nlink", "mtimeNs", "ctimeNs", "revision"] as const) assert.equal(after[key], before[key]);
    }
  });
}

const parse = createOptionsParser([...profiles, { ...formats.xz, format: "xz", names: ["xz"] }]);
for (const command of ["gzip", "xz", "zstd"]) {
  test(`${command} -k still permits hardlinked input`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/input", input);
    await linkFusePath(fs, "/input", "/other");
    const [plan] = await planOperands(context(fs), parse(command, ["-k", "/input"]));
    assert.ok(plan!.destination);
    assert.equal(plan!.sourceParent, undefined);
    await plan!.release();
  });
}
