import { mkdirFusePath, writeFuseFile, readFuseFile, symlinkFusePath, readlinkFusePath, removeFusePath, statFusePath, setattrFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s/n/n", { recursive: true });
  await writeFuseFile(fs, "/s/n/n/f", new Uint8Array([65]));
  return fs;
}

async function execute(fs: FuseFileSystem, destination = "/d", signal = new AbortController().signal) {
  let stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args: ["-r", "/s", destination], fs, cwd: "/", env: {}, signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stderr };
}

test("cp traverses the inode core without legacy canonicalization or content methods", async () => {
  const backing = await fixture();
  const result = await execute(backing);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(backing, "/d/n/n/f"), Uint8Array.of(65));
});

for (const replacement of ["/s", "/absent"]) test(`cp preflight reobserves destination replacement by ${replacement}`, async () => {
  const backing = await fixture();
  const core = backing;
  const source = await core.lookup(core.root, new TextEncoder().encode("s"));
  let changed = false, writes = 0;
  const fs: FuseFileSystem = { ...core,
    async readdir(...args) {
      const result = await core.readdir(...args);
      if (!changed && args[0] === source.ino) { changed = true; await symlinkFusePath(backing, replacement, "/d"); }
      return result;
    },
    async mkdir(...args) { writes++; return core.mkdir!(...args); },
    async create(...args) { writes++; return core.create!(...args); },
  };
  const result = await execute(fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, replacement === "/s" ? /into itself|same file/ : /ENOENT/);
  assert.equal(writes, 0);
  assert.equal(await readlinkFusePath(backing, "/d"), replacement);
  await core.forget(source.ino, 1);
});

test("cp preflight resolves a changed ancestor while its missing destination stays absent", async () => {
  const backing = await fixture();
  await mkdirFusePath(backing, "/parent");
  await symlinkFusePath(backing, "/parent", "/alias");
  const core = backing;
  const source = await core.lookup(core.root, new TextEncoder().encode("s"));
  let changed = false, writes = 0;
  const fs: FuseFileSystem = { ...core,
    async readdir(...args) {
      const result = await core.readdir(...args);
      if (!changed && args[0] === source.ino) {
        changed = true;
        await removeFusePath(backing, "/alias");
        await symlinkFusePath(backing, "/s", "/alias");
      }
      return result;
    },
    async mkdir(...args) { writes++; return core.mkdir!(...args); },
    async create(...args) { writes++; return core.create!(...args); },
  };
  const result = await execute(fs, "/alias/d");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /into itself/);
  assert.equal(writes, 0);
  await assert.rejects(statFusePath(backing, "/s/d", { ...{}, followFinal: false }), { code: "ENOENT" });
  await core.forget(source.ino, 1);
});

for (const cancellation of [false, true]) test(`cp preserves an inode traversal refusal, cancellation=${cancellation}`, async () => {
  const backing = await fixture();
  const core = backing;
  const controller = new AbortController();
  let writes = 0;
  const fs: FuseFileSystem = { ...core,
    async lookup(parent, name, options) {
      if (new TextDecoder().decode(name) === "d") {
        if (cancellation) controller.abort(false);
        options?.signal?.throwIfAborted();
        throw new FsError("ENOTSUP", { syscall: "lookup" });
      }
      return core.lookup(parent, name, options);
    },
    async mkdir(...args) { writes++; return core.mkdir!(...args); },
    async create(...args) { writes++; return core.create!(...args); },
  };
  if (cancellation) await assert.rejects(execute(fs, "/d", controller.signal), reason => reason === false);
  else {
    const result = await execute(fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/);
  }
  assert.equal(writes, 0);
});

test("cp refuses descendants when a provider violates the mkdir mode-restoration contract", async () => {
  const memory = await fixture(), core = memory;
  await setattrFusePath(memory, "/s", { mode: 0o555 });
  let children = 0, removals = 0;
  const fs: FuseFileSystem = { ...core,
    async mkdir(...args) {
      assert.equal(args[3]?.restoreMode, 0o555);
      const created = await core.mkdir!(...args);
      assert.ok(created.modeRestore);
      // This provider deliberately violates restoreMode's receipt-or-refuse contract.
      const result = { ...created };
      delete result.modeRestore;
      return result;
    },
    async create() { children++; assert.fail("invalid mkdir receipt must stop copying"); },
    async rmdir() { removals++; assert.fail("missing ownership must not authorize removal"); },
  };
  try {
    const result = await execute(fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP.*owned mode restoration/u);
    assert.equal(children, 0);
    assert.equal(removals, 0);
    assert.deepEqual(await readFuseDirectory(memory, "/d").then(entries => entries.map(entry => new TextDecoder().decode(entry.name))), []);
    assert.deepEqual(await readFuseFile(memory, "/s/n/n/f"), Uint8Array.of(65));
  } finally { await core.destroy(); }
});
