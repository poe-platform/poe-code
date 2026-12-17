import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";

// POSIX touch processes each file operand and returns failure if any fails.
for (const [code, diagnostic] of [
  ["EACCES", "permission denied"], ["EPERM", "operation not permitted"],
] as const) test(`bundled touch continues before and after a lookup ${code}`, async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(touchCommands());
  context.after(() => shell.dispose());
  const contents = new TextEncoder().encode("preserved");
  await writeFuseFile(fs, "/before", contents);
  await writeFuseFile(fs, "/denied", contents);
  const deniedBefore = await statFusePath(fs, "/denied");
  const lookup = fs.lookup.bind(fs);
  const statChild = fs.statChild?.bind(fs);
  let deny = true;
  fs.lookup = async (parent, name, options) => {
    if (deny && new TextDecoder().decode(name) === "denied") throw new FsError(code);
    return lookup(parent, name, options);
  };
  if (statChild) fs.statChild = async (parent, name, options) => {
    if (deny && new TextDecoder().decode(name) === "denied") throw new FsError(code);
    return statChild(parent, name, options);
  };
  const result = await shell.exec("touch -t 202001020304.05 /before /denied /after");
  for (const path of ["/before", "/after"]) {
    const stat = await statFusePath(fs, path);
    assert.equal(stat.atimeNs, 1577934245000000000n);
    assert.equal(stat.mtimeNs, 1577934245000000000n);
  }
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", `touch: ${code}: ${diagnostic} '/denied'\n`]);
  deny = false;
  const deniedAfter = await statFusePath(fs, "/denied");
  assert.equal(deniedAfter.atimeNs, deniedBefore.atimeNs);
  assert.equal(deniedAfter.mtimeNs, deniedBefore.mtimeNs);
  assert.deepEqual(await readFuseFile(fs, "/before"), contents);
  assert.deepEqual(await readFuseFile(fs, "/denied"), contents);
  assert.deepEqual(await readFuseFile(fs, "/after"), new Uint8Array());
});

for (const boundary of ["read-only filesystem", "argument limit"]) test(`bundled touch preserves the ${boundary}`, async context => {
  const fs = createMemoryFuseFileSystem();
  const contents = new TextEncoder().encode("preserved");
  await writeFuseFile(fs, "/existing", contents);
  const before = await statFusePath(fs, "/existing");
  const shell = new Shell({ fs: boundary === "read-only filesystem" ? createReadOnlyFuseFileSystem(fs) : fs })
    .use(touchCommands(boundary === "argument limit" ? { limits: { maxArgumentBytes: 1 } } : {}));
  context.after(() => shell.dispose());
  const result = await shell.exec("touch -t 202001020304.05 /existing /missing");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(boundary === "argument limit" ? "argument byte limit exceeded" : "read-only"), result.stderr);
  const after = await statFusePath(fs, "/existing");
  assert.equal(after.atimeNs, before.atimeNs);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.deepEqual(await readFuseFile(fs, "/existing"), contents);
  await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
});
