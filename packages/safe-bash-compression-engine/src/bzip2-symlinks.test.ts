import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readlinkFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext, FuseFileSystem } from "safe-bash-contracts";
import { planOperands, sourceBytes, unchangedSource } from "./files.js";
import { runOperand } from "./operand.js";
import { parseOptions } from "./options.js";
import { DecodedBudget, transform } from "./stream.js";

const input = Buffer.from("hello\n");
// bzip2 1.0.8: read-only stdout/test operations follow regular symlink targets.
const encoded = Buffer.from("QlpoOTFBWSZTWcHAgOIAAAFBAAAQAkSgADDNAMNGKZcXckU4UJDBwIDi", "base64");

function context(fs: FuseFileSystem, signal = new AbortController().signal): CommandContext {
  return { command: "bzip2", args: [], cwd: "/", env: {}, fs, signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
}

for (const [command, args, contents] of [
  ["bzcat", [], encoded], ["bzip2", ["-dc"], encoded],
  ["bzip2", ["-t"], encoded], ["bzip2", ["-c"], input],
] as const) {
  test(`${command} ${args.join(" ")} reads the linked target without replacing it`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/target", contents);
    await symlinkFusePath(fs, "target", "/link");
    const before = await statFusePath(fs, "/target");
    const output: Uint8Array[] = [];
    const ctx = { ...context(fs), stdout: { async write(chunk: Uint8Array) { output.push(chunk); } } };
    const options = parseOptions(command, [...args, "/link"]);
    const [plan] = await planOperands(ctx, options);
    assert.equal(plan!.realSource, "/target");
    assert.equal(plan!.sourceEntry!.attr.type, "file");
    await runOperand(ctx, plan!, options, new DecodedBudget());
    if (options.test) assert.equal(output.length, 0);
    else if (options.decompress) assert.deepEqual(Buffer.concat(output), input);
    else {
      const decoded: Uint8Array[] = [];
      await transform((async function* () { yield* output; })(), async source => {
        for await (const chunk of source) decoded.push(chunk);
      }, parseOptions("bzip2", ["-dc"]), ctx.signal);
      assert.deepEqual(Buffer.concat(decoded), input);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), contents);
    assert.equal(await readlinkFusePath(fs, "/link"), "target");
    const after = await statFusePath(fs, "/target");
    assert.equal(after.ino, before.ino);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.ctimeNs, before.ctimeNs);
    await assert.rejects(statFusePath(fs, "/target.bz2"), { code: "ENOENT" });
    await assert.rejects(statFusePath(fs, "/link.bz2"), { code: "ENOENT" });
  });
}

test("bzip2 refuses broken links and symlinks in replacement mode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", input);
  await symlinkFusePath(fs, "target", "/link");
  await symlinkFusePath(fs, "missing", "/broken");
  for (const args of [["/link"], ["-k", "/link"], ["-d", "/link"]]) {
    await assert.rejects(planOperands(context(fs), parseOptions("bzip2", args)), { code: "EINVAL" });
  }
  for (const flag of ["-c", "-dc", "-t"]) {
    await assert.rejects(planOperands(context(fs), parseOptions("bzip2", [flag, "/broken"])), { code: "ENOENT" });
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), input);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
});

for (const change of ["target", "link"] as const) {
  test(`bzip2 detects a replaced ${change} before reading the linked operand`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/target", input);
    await symlinkFusePath(fs, "target", "/link");
    const ctx = context(fs);
    const [plan] = await planOperands(ctx, parseOptions("bzip2", ["-c", "/link"]));
    try {
      if (change === "target") {
        await renameFusePath(fs, "/target", "/retained");
        await writeFuseFile(fs, "/target", input);
      } else {
        await writeFuseFile(fs, "/other", input);
        await renameFusePath(fs, "/link", "/old-link");
        await symlinkFusePath(fs, "other", "/link");
      }
      await assert.rejects(unchangedSource(ctx, plan!), { code: "EBUSY" });
      await assert.rejects(async () => {
        for await (const ignoredChunk of sourceBytes(ctx, plan!, ctx.signal)) assert.fail("changed target was read");
      }, { code: "EBUSY" });
    } finally { await plan!.release(); }
  });
}

test("bzip2 linked input keeps 64 KiB reads and releases handles on cancellation", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/target", new Uint8Array(65537));
  await symlinkFusePath(memory, "target", "/link");
  const controller = new AbortController();
  const reason = new Error("cancel linked input");
  let lookups = 0, forgets = 0, opens = 0, releases = 0;
  const fs: FuseFileSystem = { ...memory,
    async lookup(...args) { const entry = await memory.lookup(...args); lookups++; return entry; },
    async forget(ino, count) { forgets += count; return memory.forget(ino, count); },
    async open(...args) { const handle = await memory.open(...args); opens++; return handle; },
    async release(...args) { releases++; return memory.release(...args); },
    async read(...args) { assert.equal(args[3], 65536); return memory.read(...args); },
  };
  const ctx = context(fs);
  const [plan] = await planOperands(ctx, parseOptions("bzip2", ["-c", "/link"]));
  try {
    await assert.rejects(async () => {
      for await (const chunk of sourceBytes(ctx, plan!, controller.signal)) {
        assert.equal(chunk.length, 65536);
        controller.abort(reason);
      }
    }, error => error === reason);
  } finally { await plan!.release(); }
  assert.ok(opens > 0);
  assert.equal(opens, releases);
  assert.equal(lookups, forgets);
});

test("bzip2 regular input still rejects replacement by a symlink to the same inode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", input);
  const ctx = context(fs);
  const options = parseOptions("bzip2", ["-c", "/target"]);
  const [plan] = await planOperands(ctx, options);
  await renameFusePath(fs, "/target", "/retained");
  await symlinkFusePath(fs, "retained", "/target");
  await assert.rejects(runOperand(ctx, plan!, options, new DecodedBudget()), { code: "EBUSY" });
  assert.equal(await readlinkFusePath(fs, "/target"), "retained");
});

test("bzip2 detects linked target changes during streaming", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new Uint8Array(65537));
  await symlinkFusePath(fs, "target", "/link");
  const ctx = context(fs);
  const [plan] = await planOperands(ctx, parseOptions("bzip2", ["-c", "/link"]));
  try {
    await assert.rejects(async () => {
      for await (const chunk of sourceBytes(ctx, plan!, ctx.signal)) {
        assert.equal(chunk.length, 65536);
        await writeFuseFile(fs, "/target", input);
      }
    }, { code: "EBUSY" });
  } finally { await plan!.release(); }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), input);
});
