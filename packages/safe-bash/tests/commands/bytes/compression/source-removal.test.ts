import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { run, wrap } from "./helpers.js";
import { Shell } from "../../../../src/shell/shell.js";
import { CommandRegistry } from "../../../../src/contracts/index.js";
import { createCompressionCommands } from "../../../../src/commands/bytes/compression/index.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

for (const race of ["ancestor", "replacement", "revision"] as const) {
  test(`gzip: conditional source removal preserves ${race} changes`, async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/work/sub", { recursive: true });
    await mkdirFusePath(memory, "/private");
    await writeFuseFile(memory, "/work/sub/a", Buffer.from("ordinary"));
    await writeFuseFile(memory, "/private/a", Buffer.from("topsecret"));
    let reached = false;
    const mutate = async () => {
      reached = true;
      if (race === "ancestor") {
        await renameFusePath(memory, "/work/sub", "/work/held");
        await symlinkFusePath(memory, "/private", "/work/sub");
      } else {
        if (race === "replacement") await renameFusePath(memory, "/work/sub/a", "/work/sub/held");
        await writeFuseFile(memory, "/work/sub/a", Buffer.from("changed"));
      }
    };
    const fs = wrap(memory, {
      async unlink(...args) { await mutate(); await memory.unlink!(...args); },
    });
    const shell = new Shell({ fs, cwd: "/work", commands: new CommandRegistry(createCompressionCommands()) });
    const result = await shell.exec("gzip sub/a");
    await shell.dispose();
    assert.equal(reached, true, "source removal must be reached");
    assert.notEqual(result.exitCode, 0, "changed source cleanup must fail");
    assert.equal(Buffer.from(await readFuseFile(memory, "/private/a")).toString(), "topsecret");
    const parent = race === "ancestor" ? "/work/held" : "/work/sub";
    assert.equal(gunzipSync(await readFuseFile(memory, parent + "/a.gz")).toString(), "ordinary");
    assert.equal(Buffer.from(await readFuseFile(memory, parent + "/a")).toString(), race === "ancestor" ? "ordinary" : "changed");
  });
}

for (const missing of ["method", "revision"] as const) {
  test(`gzip: refuses automatic source removal without native ${missing}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("ordinary"));
    const fs = wrap(memory, {
      ...(missing === "method" ? { unlink: undefined } : {}),
      async lookup(...args) {
        const entry = await memory.lookup(...args);
        if (missing !== "revision" || entry.attr.type !== "file") return entry;
        const { revision: ignored, ...attr } = entry.attr;
        return { ...entry, attr };
      },
    });
    const refused = await run("gzip", ["input"], undefined, { fs });
    assert.notEqual(refused.exitCode, 0);
    assert.match(refused.stderr, /conditional source removal/);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => Buffer.from(entry.name).toString()), ["input"]);
    const kept = await run("gzip", ["-k", "input"], undefined, { fs });
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.equal(gunzipSync(await readFuseFile(memory, "/input.gz")).toString(), "ordinary");
  });
}

test("gzip uses retained inode authority without display identity metadata", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("ordinary"));
  const fs = wrap(memory, { async lookup(...args) {
    const entry = await memory.lookup(...args);
    const { ino: ignoredIno, dev: ignoredDev, identityDomain: ignoredDomain, ...attr } = entry.attr;
    return { ...entry, attr };
  } });
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(gunzipSync(await readFuseFile(memory, "/input.gz")).toString(), "ordinary");
  await assert.rejects(statFusePath(memory, "/input"), { code: "ENOENT" });
});
