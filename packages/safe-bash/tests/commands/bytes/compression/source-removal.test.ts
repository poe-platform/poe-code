import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { run, wrap } from "./helpers.js";
import { Shell } from "../../../../src/shell/shell.js";
import { CommandRegistry } from "../../../../src/contracts/index.js";
import { createCompressionCommands } from "../../../../src/commands/bytes/compression/index.js";
import { createMemoryFileSystem } from "../../../../src/fs/memory/index.js";

for (const race of ["ancestor", "replacement", "revision"] as const) {
  test(`gzip: conditional source removal preserves ${race} changes`, async () => {
    const memory = createMemoryFileSystem();
    await memory.mkdir("/work/sub", { recursive: true });
    await memory.mkdir("/private");
    await memory.writeFile("/work/sub/a", Buffer.from("ordinary"));
    await memory.writeFile("/private/a", Buffer.from("topsecret"));
    let reached = false;
    const mutate = async () => {
      reached = true;
      if (race === "ancestor") {
        await memory.rename("/work/sub", "/work/held");
        await memory.symlink("/private", "/work/sub");
      } else {
        if (race === "replacement") await memory.rename("/work/sub/a", "/work/sub/held");
        await memory.writeFile("/work/sub/a", Buffer.from("changed"));
      }
    };
    const fs = wrap(memory, {
      async unlink(...args) { await mutate(); await memory.fuse!.unlink!(...args); },
    });
    const shell = new Shell({ fs, cwd: "/work", commands: new CommandRegistry(createCompressionCommands()) });
    const result = await shell.exec("gzip sub/a");
    await shell.dispose();
    assert.equal(reached, true, "source removal must be reached");
    assert.notEqual(result.exitCode, 0, "changed source cleanup must fail");
    assert.equal(Buffer.from(await memory.readFile("/private/a")).toString(), "topsecret");
    const parent = race === "ancestor" ? "/work/held" : "/work/sub";
    assert.equal(gunzipSync(await memory.readFile(parent + "/a.gz")).toString(), "ordinary");
    assert.equal(Buffer.from(await memory.readFile(parent + "/a")).toString(), race === "ancestor" ? "ordinary" : "changed");
  });
}

for (const missing of ["method", "revision"] as const) {
  test(`gzip: refuses automatic source removal without native ${missing}`, async () => {
    const memory = createMemoryFileSystem();
    await memory.writeFile("/input", Buffer.from("ordinary"));
    const fs = wrap(memory, {
      ...(missing === "method" ? { unlink: undefined } : {}),
      async lookup(...args) {
        const entry = await memory.fuse!.lookup(...args);
        if (missing !== "revision" || entry.attr.type !== "file") return entry;
        const { revision: ignored, ...attr } = entry.attr;
        return { ...entry, attr };
      },
    });
    const refused = await run("gzip", ["input"], undefined, { fs });
    assert.notEqual(refused.exitCode, 0);
    assert.match(refused.stderr, /conditional source removal/);
    assert.deepEqual((await memory.readdir("/")).map(entry => entry.name), ["input"]);
    const kept = await run("gzip", ["-k", "input"], undefined, { fs });
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.equal(gunzipSync(await memory.readFile("/input.gz")).toString(), "ordinary");
  });
}

test("gzip uses retained inode authority without display identity metadata", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/input", Buffer.from("ordinary"));
  const fs = wrap(memory, { async lookup(...args) {
    const entry = await memory.fuse!.lookup(...args);
    const { ino: ignoredIno, dev: ignoredDev, identityDomain: ignoredDomain, ...attr } = entry.attr;
    return { ...entry, attr };
  } });
  const result = await run("gzip", ["input"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(gunzipSync(await memory.readFile("/input.gz")).toString(), "ordinary");
  await assert.rejects(memory.stat("/input"), { code: "ENOENT" });
});
