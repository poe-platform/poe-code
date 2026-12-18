import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readlinkFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { createOptionsParser, formats } from "./options.js";
import { DecodedBudget } from "./stream.js";

const parse = createOptionsParser([{ ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat"] }]);
const input = Buffer.from("hello\n");
// XZ Utils 5.8.3 suffix.c and file_io.c: aliases depend on compression format;
// stdout, keep and force follow links, but force removes the link, not its target.
function context(fs: FuseFileSystem): CommandContext {
  return { command: "xz", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
}
async function run(fs: FuseFileSystem, args: string[]) {
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const ctx = { ...context(fs), stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } };
  const options = parse("xz", ["-0", ...args]);
  const plans = await planOperands(ctx, options);
  try { for (const plan of plans) await runOperand(ctx, plan, options, new DecodedBudget()); }
  finally { await Promise.all(plans.map(plan => plan.release())); }
  return { output: Buffer.concat(output), errors: Buffer.concat(errors).toString() };
}

for (const suffix of [".tlz", ".txz", ".lzma", ".xz"]) {
  test(`xz decompresses ${suffix} using the archive name`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", input);
    const encoded = await run(fs, ["-c", ...(suffix === ".tlz" || suffix === ".lzma" ? ["-Flzma"] : []), "/input"]);
    await writeFuseFile(fs, `/archive${suffix}`, encoded.output);
    const result = await run(fs, ["-d", `/archive${suffix}`]);
    assert.equal(result.errors, "");
    assert.equal(result.output.length, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, suffix === ".tlz" || suffix === ".txz" ? "/archive.tar" : "/archive")), input);
    await assert.rejects(statFusePath(fs, `/archive${suffix}`), { code: "ENOENT" });
  });
}

for (const [format, suffix, neighbor] of [["xz", ".txz", ".tlz"], ["lzma", ".tlz", ".txz"]]) {
  test(`${format} skips ${suffix} even with force and a custom suffix`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/input${suffix}`, input);
    for (const extra of [[], ["-f"], ["-S", ".packed"]]) {
      const result = await run(fs, [`-F${format}`, ...extra, `/input${suffix}`]);
      assert.match(result.errors, /suffix.*skipping/);
      assert.equal(result.output.length, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/input${suffix}`)), input);
      await assert.rejects(statFusePath(fs, `/input${suffix}.${format}`), { code: "ENOENT" });
      await assert.rejects(statFusePath(fs, `/input${suffix}.packed`), { code: "ENOENT" });
    }
    await writeFuseFile(fs, `/neighbor${neighbor}`, input);
    assert.equal((await run(fs, [`-F${format}`, `/neighbor${neighbor}`])).errors, "");
    assert.ok((await readFuseFile(fs, `/neighbor${neighbor}.${format}`)).length > 0);
    assert.ok((await run(fs, ["-c", `-F${format}`, `/input${suffix}`])).output.length > 0);
  });
}

for (const flag of ["-c", "-k", "-f"]) {
  test(`xz ${flag} follows the link and preserves the target`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/target", input);
    await symlinkFusePath(fs, "target", "/link");
    const result = await run(fs, [flag, "/link"]);
    assert.equal(result.errors, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), input);
    if (flag === "-f") await assert.rejects(statFusePath(fs, "/link", { followFinal: false }), { code: "ENOENT" });
    else assert.equal(await readlinkFusePath(fs, "/link"), "target");
    if (flag !== "-c") {
      assert.deepEqual((await run(fs, ["-dc", "/link.xz"])).output, input);
      assert.equal(result.output.length, 0);
    } else assert.ok(result.output.length > 0);
    await assert.rejects(statFusePath(fs, "/target.xz"), { code: "ENOENT" });
  });
}

test("xz skips symlinks by default and still rejects dangling links with keep", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", input);
  await symlinkFusePath(fs, "target", "/link");
  assert.match((await run(fs, ["/link"])).errors, /symbolic link.*skipping/);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
  await symlinkFusePath(fs, "missing", "/broken");
  await assert.rejects(run(fs, ["-k", "/broken"]), { code: "ENOENT" });
});

for (const mode of [0o4640, 0o2640, 0o1640]) {
  test(`xz skips special mode ${mode.toString(8)} unless keeping, forcing or using stdout`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", input);
    await setattrFusePath(fs, "/input", { mode });
    assert.match((await run(fs, ["/input"])).errors, /bit set, skipping/);
    await assert.rejects(statFusePath(fs, "/input.xz"), { code: "ENOENT" });
    for (const flag of ["-c", "-k", "-f"]) {
      assert.equal((await run(fs, [flag, "/input"])).errors, "");
      if (flag !== "-c") assert.equal((await statFusePath(fs, "/input.xz")).mode! & 0o7777, mode & 0o777);
    }
  });
}

test("xz preserves source timestamps, permission bits and ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  await setattrFusePath(fs, "/input", { mode: 0o640, atimeNs: 123456789n, mtimeNs: 987654321n });
  const before = await statFusePath(fs, "/input");
  await run(fs, ["/input"]);
  const after = await statFusePath(fs, "/input.xz");
  for (const key of ["mode", "uid", "gid", "atimeNs", "mtimeNs"] as const) assert.equal(after[key], before[key], key);
});

test("xz refuses a changed symlink before publishing or removing anything", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", input);
  await symlinkFusePath(fs, "target", "/link");
  const ctx = context(fs), options = parse("xz", ["-f", "/link"]);
  const [plan] = await planOperands(ctx, options);
  await renameFusePath(fs, "/link", "/old-link");
  await symlinkFusePath(fs, "target", "/link");
  await assert.rejects(runOperand(ctx, plan!, options, new DecodedBudget()), { code: "EBUSY" });
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), input);
  await assert.rejects(statFusePath(fs, "/link.xz"), { code: "ENOENT" });
});

test("xz integrity tests follow symlinks and accept special modes without producing files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  const encoded = await run(fs, ["-c", "/input"]);
  await writeFuseFile(fs, "/target", encoded.output);
  await setattrFusePath(fs, "/target", { mode: 0o4640 });
  await symlinkFusePath(fs, "target", "/link");
  const result = await run(fs, ["-t", "/link"]);
  assert.equal(result.errors, "");
  assert.equal(result.output.length, 0);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), encoded.output);
});
