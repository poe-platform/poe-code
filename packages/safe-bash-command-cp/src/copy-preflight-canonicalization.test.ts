import assert from "node:assert/strict";
import test from "node:test";
import { FsError, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";
import { createMemoryFileSystem } from "@poe-code/safe-fs";

async function fixture() {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/s/n/n", { recursive: true });
  await fs.writeFile("/s/n/n/f", new Uint8Array([65]));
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
  const result = await execute(backing.fuse!);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await backing.readFile("/d/n/n/f"), Uint8Array.of(65));
});

for (const replacement of ["/s", "/absent"]) test(`cp preflight reobserves destination replacement by ${replacement}`, async () => {
  const backing = await fixture();
  const core = backing.fuse!;
  const source = await core.lookup(core.root, new TextEncoder().encode("s"));
  let changed = false, writes = 0;
  const fs: FuseFileSystem = { ...core,
    async readdir(...args) {
      const result = await core.readdir(...args);
      if (!changed && args[0] === source.ino) { changed = true; await backing.symlink(replacement, "/d"); }
      return result;
    },
    async mkdir(...args) { writes++; return core.mkdir!(...args); },
    async create(...args) { writes++; return core.create!(...args); },
  };
  const result = await execute(fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, replacement === "/s" ? /into itself|same file/ : /ENOENT/);
  assert.equal(writes, 0);
  assert.equal(await backing.readlink("/d"), replacement);
  await core.forget(source.ino, 1);
});

test("cp preflight resolves a changed ancestor while its missing destination stays absent", async () => {
  const backing = await fixture();
  await backing.mkdir("/parent");
  await backing.symlink("/parent", "/alias");
  const core = backing.fuse!;
  const source = await core.lookup(core.root, new TextEncoder().encode("s"));
  let changed = false, writes = 0;
  const fs: FuseFileSystem = { ...core,
    async readdir(...args) {
      const result = await core.readdir(...args);
      if (!changed && args[0] === source.ino) {
        changed = true;
        await backing.rm("/alias");
        await backing.symlink("/s", "/alias");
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
  await assert.rejects(backing.lstat("/s/d"), { code: "ENOENT" });
  await core.forget(source.ino, 1);
});

for (const cancellation of [false, true]) test(`cp preserves an inode traversal refusal, cancellation=${cancellation}`, async () => {
  const backing = await fixture();
  const core = backing.fuse!;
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
