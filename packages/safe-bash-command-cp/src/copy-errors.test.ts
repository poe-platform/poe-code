import { linkFusePath, mkdirFusePath, writeFuseFile, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createCpCommand } from "./index.js";

async function execute(fs: FuseFileSystem, args: string[], signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args, fs: fs, cwd: "/", env: {}, signal,
    stdin: toByteSource(""), stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stdout, stderr };
}

for (const option of ["-P", "-a"]) {
  for (const link of ["target", "/target"]) {
    for (const destination of ["/target", "/alias"]) {
      test(`cp ${option} rejects ${link} resolving to ${destination} before replacing it`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          const contents = new TextEncoder().encode("src");
          await writeFuseFile(fs, "/target", contents);
          await linkFusePath(fs, "/target", "/alias");
          await symlinkFusePath(fs, link, "/l");
          const original = await statFusePath(fs, destination);
          const result = await execute(fs, [option, "/l", destination]);
          assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: `cp: '/l' and '${destination}' are the same file\n` });
          const retained = await statFusePath(fs, destination, { followFinal: false });
          assert.equal(retained.type, "file");
          assert.equal(retained.ino, original.ino);
          assert.deepEqual(await readFuseFile(fs, destination), contents);
          assert.equal(await readlinkFusePath(fs, "/l"), link);
        } finally { await fs.destroy(); }
      });
    }
  }
  for (const link of ["target", "/target", "missing", "l", "target/child"]) {
    test(`cp ${option} preserves ${link} when replacing a distinct destination`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const contents = new TextEncoder().encode("src");
        await writeFuseFile(fs, "/target", contents);
        await writeFuseFile(fs, "/copy", Uint8Array.of(9));
        await symlinkFusePath(fs, link, "/l");
        assert.deepEqual(await execute(fs, [option, "/l", "/copy"]), { exitCode: 0, stdout: "", stderr: "" });
        assert.equal((await statFusePath(fs, "/copy", { followFinal: false })).type, "symlink");
        assert.equal(await readlinkFusePath(fs, "/copy"), link);
        assert.deepEqual(await readFuseFile(fs, "/target"), contents);
      } finally { await fs.destroy(); }
    });
  }
}

for (const code of ["EACCES", "EPERM", "EROFS", "ENOTSUP"] as const) {
  for (const recursive of [false, true]) {
    test(`cp continues past ${code} in ${recursive ? "a directory" : "source operands"}`, async () => {
      const backing = createMemoryFuseFileSystem();
      await mkdirFusePath(backing, "/source");
      await mkdirFusePath(backing, "/target");
      for (const name of ["before", "denied", "later"]) {
        await writeFuseFile(backing, `/source/${name}`, new TextEncoder().encode(name));
      }
      const fs: FuseFileSystem = { ...backing,
        async lookup(parent, name, options) {
          if (new TextDecoder().decode(name) === "denied") {
            throw new FsError(code, { syscall: "lookup", path: "/source/denied" });
          }
          return backing.lookup(parent, name, options);
        },
      };
      try {
        const args = recursive ? ["-RvT", "/source", "/target"]
          : ["-v", "/source/before", "/source/denied", "/source/later", "/target"];
        const result = await execute(fs, args);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
        assert.ok(result.stderr.includes(code), result.stderr);
        assert.ok(result.stderr.includes("/source/denied"), result.stderr);
        for (const name of ["before", "later"]) {
          assert.deepEqual(await readFuseFile(backing, `/target/${name}`), new TextEncoder().encode(name));
          assert.ok(result.stdout.includes(`'/source/${name}' -> '/target/${name}'\n`), result.stdout);
        }
        await assert.rejects(statFusePath(backing, "/target/denied"), { code: "ENOENT" });
        assert.deepEqual(await readFuseFile(backing, "/source/denied"), new TextEncoder().encode("denied"));
      } finally { await backing.destroy(); }
    });
  }
}

test("cp preserves a hard-link refusal while copying unrelated operands", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/target");
  await writeFuseFile(backing, "/first", Uint8Array.of(1));
  await linkFusePath(backing, "/first", "/alias");
  await writeFuseFile(backing, "/later", Uint8Array.of(2));
  const fs = { ...backing };
  delete fs.link;
  try {
    const result = await execute(fs, ["--preserve=links", "/first", "/alias", "/later", "/target"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
    assert.ok(result.stderr.includes("ENOTSUP"), result.stderr);
    assert.deepEqual(await readFuseFile(backing, "/target/first"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(backing, "/target/later"), Uint8Array.of(2));
    await assert.rejects(statFusePath(backing, "/target/alias"), { code: "ENOENT" });
  } finally { await backing.destroy(); }
});

for (const nested of [false, true]) {
  test(`cp continues after multiple conflicting ${nested ? "nested " : ""}entries`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = nested ? "/s/a" : "/s";
    await mkdirFusePath(fs, source, { recursive: true });
    for (const name of ["b", "c", "d"]) {
      await writeFuseFile(fs, `${source}/${name}`, new TextEncoder().encode(name));
    }
    await writeFuseFile(fs, "/s/z", new TextEncoder().encode("later sibling"));
    const target = nested ? "/t/s/a" : "/t/s";
    for (const name of ["b", "c"]) await mkdirFusePath(fs, `${target}/${name}`, { recursive: true });
    const result = await execute(fs, ["-r", "/s", "/t"]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, `${target}/d`), new TextEncoder().encode("d"));
    assert.deepEqual(await readFuseFile(fs, "/t/s/z"), new TextEncoder().encode("later sibling"));
    assert.equal(result.stderr.trim().split("\n").length, 2, result.stderr);
    for (const name of ["b", "c"]) {
      assert.ok(result.stderr.includes(`${target}/${name}`), result.stderr);
      assert.equal((await statFusePath(fs, `${target}/${name}`)).type, "directory");
      assert.deepEqual(await readFuseFile(fs, `${source}/${name}`), new TextEncoder().encode(name));
    }
  });
}

test("cp -rL copies siblings after a dangling source symlink", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s");
  await symlinkFusePath(fs, "missing", "/s/b");
  await writeFuseFile(fs, "/s/c", new Uint8Array([2]));
  const result = await execute(fs, ["-rL", "/s", "/t"]);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/t/c"), new Uint8Array([2]));
  assert.equal(result.stderr.trim().split("\n").length, 1, result.stderr);
  assert.ok(result.stderr.includes("/s/b"), result.stderr);
  await assert.rejects(statFusePath(fs, "/t/b", { ...{}, followFinal: false }), { code: "ENOENT" });
});

test("cp stops recursive copying on cancellation without reporting a file error", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s");
  await writeFuseFile(fs, "/s/b", new Uint8Array([1]));
  await writeFuseFile(fs, "/s/c", new Uint8Array([2]));
  const controller = new AbortController();
  const core = fs;
  const lookup = core.lookup.bind(core);
  let reads = 0;
  core.lookup = async (parent, name, options) => {
    if (new TextDecoder().decode(name) === "b" && ++reads === 2) controller.abort(false);
    return lookup(parent, name, options);
  };
  await assert.rejects(execute(fs, ["-r", "/s", "/t"], controller.signal), reason => reason === false);
  await assert.rejects(statFusePath(fs, "/t/c", { ...{}, followFinal: false }), { code: "ENOENT" });
});
