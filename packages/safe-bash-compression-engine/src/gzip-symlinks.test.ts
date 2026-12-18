import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, readlinkFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { withInputByteBudget, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { planOperands, sourceBytes } from "./files.js";
import { runOperand } from "./operand.js";
import { parseOptions } from "./options.js";
import { DecodedBudget } from "./stream.js";

const input = Buffer.from("hello\n");
const encoded = gzipSync(input);

function context(fs: FuseFileSystem): CommandContext {
  return { command: "gzip", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write() { assert.fail("unexpected stderr"); } } };
}

// GNU gzip 1.13 follows file symlinks for stdout and integrity checks.
for (const [command, args] of [
  ["gzip", ["-dc"]], ["gzip", ["-t"]], ["gzip", ["-c"]], ["gunzip", ["-c"]], ["zcat", []],
] as const) {
  test(`${command} ${args.join(" ")} follows a confined file symlink without changing it`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const options = parseOptions(command, [...args, "/link"]);
    const contents = options.decompress ? encoded : input;
    await writeFuseFile(fs, "/target", contents);
    await symlinkFusePath(fs, "../../target", "/link");
    const before = await statFusePath(fs, "/target");
    const chunks: Uint8Array[] = [];
    const ctx = { ...context(fs), stdout: { async write(chunk: Uint8Array) { chunks.push(chunk.slice()); } } };
    const [plan] = await planOperands(ctx, options);
    assert.equal(await runOperand(ctx, plan!, options, new DecodedBudget()), false);
    if (options.test) assert.equal(chunks.length, 0);
    else assert.deepEqual(options.decompress ? Buffer.concat(chunks) : gunzipSync(Buffer.concat(chunks)), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), contents);
    assert.equal(await readlinkFusePath(fs, "/link"), "../../target");
    const after = await statFusePath(fs, "/target");
    assert.equal(after.ino, before.ino);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.ctimeNs, before.ctimeNs);
    await assert.rejects(statFusePath(fs, "/target.gz"), { code: "ENOENT" });
    await assert.rejects(statFusePath(fs, "/link.gz"), { code: "ENOENT" });
  });
}

test("gzip keeps replacement mode separate and rejects invalid linked inputs", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/target", encoded);
  await symlinkFusePath(fs, "target", "/link");
  await symlinkFusePath(fs, "../../missing", "/broken");
  await symlinkFusePath(fs, "cycle", "/cycle");
  await mkdirFusePath(fs, "/directory");
  await symlinkFusePath(fs, "directory", "/dirlink");
  for (const args of [["/link"], ["-k", "/link"], ["-f", "/link"], ["-d", "/link"]]) {
    await assert.rejects(planOperands(context(fs), parseOptions("gzip", args)), { code: "EINVAL" });
  }
  for (const flag of ["-c", "-dc", "-t"]) {
    for (const [path, code] of [["/broken", "ENOENT"], ["/cycle", "ELOOP"], ["/dirlink", "EINVAL"]]) {
      await assert.rejects(planOperands(context(fs), parseOptions("gzip", [flag, path!])), { code });
    }
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), encoded);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
});

for (const change of ["target", "link"] as const) {
  test(`gzip rejects a replaced ${change} before reading`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", encoded);
    await symlinkFusePath(fs, "target", "/link");
    const ctx = { ...context(fs), stdout: { async write() { assert.fail("changed input was read"); } } };
    const options = parseOptions("gzip", ["-dc", "/link"]);
    const [plan] = await planOperands(ctx, options);
    await renameFusePath(fs, `/${change}`, "/retained");
    if (change === "target") await writeFuseFile(fs, "/target", encoded);
    else {
      await writeFuseFile(fs, "/other", encoded);
      await symlinkFusePath(fs, "other", "/link");
    }
    await assert.rejects(runOperand(ctx, plan!, options, new DecodedBudget()), { code: "EBUSY" });
  });
}

for (const flag of ["-dc", "-t"]) test(`gzip ${flag} enforces the input budget through symlinks`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/target", encoded);
  await symlinkFusePath(fs, "target", "/link");
  const reason = new Error("input budget exceeded");
  const execute = withInputByteBudget(async ctx => {
    const options = parseOptions("gzip", [flag, "/link"]);
    const [plan] = await planOperands(ctx, options);
    await runOperand(ctx, plan!, options, new DecodedBudget());
    return { exitCode: 0 };
  });
  await assert.rejects(execute({ ...context(fs),
    inputBudget: { maxBytes: encoded.length - 1, check(total) { if (total >= encoded.length) throw reason; } },
    stdout: { async write() { assert.fail("output exceeded input budget"); } },
  }), error => error === reason);
});

test("gzip linked input keeps bounded reads and releases handles on cancellation", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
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
  const [plan] = await planOperands(ctx, parseOptions("gzip", ["-c", "/link"]));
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
