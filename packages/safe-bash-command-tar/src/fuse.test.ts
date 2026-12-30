import { writeFuseFile, readFuseDirectory, mkdirFusePath, readFuseFile, renameFusePath, type FuseRevision, type FuseInode } from '@poe-code/safe-fs/core';
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createMountFuseFileSystem, FsError } from "@poe-code/safe-fs/runtime-core";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import type { CommandContext } from "safe-bash-contracts";
import { toByteSource } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";
import { headerBytes } from "./format.js";

for (const mounted of [false, true]) for (const unavailable of ["method", "admission"] as const) {
  test(`tar rejects unsupported extraction before directory effects: mounted=${mounted}, unavailable=${unavailable}`, async () => {
    const backing = createMemoryFuseFileSystem(), outer = createMemoryFuseFileSystem();
    const core = backing;
    let mutations = 0, archiveLookups = 0, retained = 0;
    const target: CommandContext["fs"] = { ...core,
      async lookup(...args: Parameters<typeof core.lookup>) {
        if (new TextDecoder().decode(args[1]) === "archive.tar") archiveLookups++;
        const entry = await core.lookup(...args);
        retained++;
        return unavailable === "admission" ? { ...entry, attr: { ...entry.attr, atomicPublication: false } } : entry;
      },
      async forget(...args: Parameters<typeof core.forget>) { retained -= args[1]; await core.forget(...args); },
      async getattr(...args: Parameters<typeof core.getattr>) {
        const attr = await core.getattr(...args);
        return unavailable === "admission" ? { ...attr, atomicPublication: false } : attr;
      },
      async mkdir(...args: Parameters<NonNullable<typeof core.mkdir>>) { mutations++; return core.mkdir!(...args); },
      async publish() { mutations++; throw new FsError("ENOTSUP"); },
    };
    if (unavailable === "method") delete target.publish;
    const fs = mounted ? createMountFuseFileSystem([
      { path: "/", core: outer, readOnly: false }, { path: "/host", core: target, readOnly: false },
    ]) : target;
    const entry = { name: "package/", type: "5", linkname: "", size: 0, mode: 0o755, uid: 0, gid: 0, mtimeNs: 0n };
    const archive = Buffer.concat([headerBytes(entry), headerBytes({ ...entry, name: "package/file", type: "0", size: 7 }),
      Buffer.from("payload"), new Uint8Array(505), new Uint8Array(1024)]);
    await writeFuseFile(backing, "/archive.tar", archive);
    try {
      for (const args of [["xf", "-"], ["xf", "archive.tar"], ["xf", "-", "--one-top-level=top"], ["tf", "-"], ["xOf", "-"]]) {
        let stdout = "", stderr = "";
        const result = await createTarCommand().execute({ command: "tar", args, fs, cwd: mounted ? "/host" : "/", env: {},
          stdin: toByteSource(archive), signal: new AbortController().signal,
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        assert.equal(result.exitCode, args[0] === "xf" ? 2 : 0, stderr);
        if (args[0] === "tf") assert.equal(stdout, "package/\npackage/file\n");
        if (args[0] === "xOf") assert.equal(stdout, "payload");
        assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["archive.tar"]);
        assert.equal(mutations, 0);
        assert.equal(archiveLookups, 0);
        assert.equal(retained, 0);
      }
    } finally { if (mounted) await fs.destroy(); await core.destroy(); await outer.destroy(); }
  });
}

for (const opaque of [false, true]) test(`tar creates and reads an archive through the inode filesystem: opaque=${opaque}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/note", new TextEncoder().encode("archive bytes"));
  const inputs = new Set<FuseInode>(), revisions = new WeakMap<FuseRevision, FuseRevision>();
  const fs = { ...backing,
    async lookup(...args: Parameters<typeof backing.lookup>) {
      const entry = await backing.lookup(...args);
      if (["note", "next", "archive.tar"].includes(Buffer.from(args[1]).toString())) inputs.add(entry.ino);
      return entry;
    },
    async getattr(...args: Parameters<typeof backing.getattr>) {
      const [ino, fh, options] = args, expected = options?.expected;
      const attr = await backing.getattr(ino, fh, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) });
      if (!inputs.has(ino) || !attr.revision) return attr;
      const revision = {} as FuseRevision;
      revisions.set(revision, attr.revision);
      return { ...attr, revision };
    },
  };
  const run = async (args: string[]) => {
    let stdout = "", stderr = "";
    const result = await createTarCommand().execute({ command: "tar", args, fs: opaque && ["cf", "rf"].includes(args[0]!) ? fs : backing, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      inputBudget: { maxBytes: Infinity, check() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    return stdout;
  };
  await run(["cf", "archive.tar", "note"]);
  assert.equal(await run(["xOf", "archive.tar"]), "archive bytes");
  await mkdirFusePath(backing, "/out");
  await run(["xf", "archive.tar", "-C", "/out"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/out/note")), "archive bytes");
  await writeFuseFile(backing, "/next", new TextEncoder().encode("more"));
  await run(["rf", "archive.tar", "next"]);
  assert.equal(await run(["tf", "archive.tar"]), "note\nnext\n");
});

test("tar refuses publication after an extraction ancestor is moved", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/note", new TextEncoder().encode("new bytes"));
  await mkdirFusePath(backing, "/out");
  await writeFuseFile(backing, "/out/note", new TextEncoder().encode("original bytes"));
  const core = backing;
  let move = false;
  const view = new Proxy(core, { get(target, property) {
    if (property === "publish") return async (...args: Parameters<NonNullable<typeof core.publish>>) => {
      const [parent, name, source, options] = args;
      const input = async function* () {
        for await (const bytes of source) {
          if (move) {
            move = false;
            await renameFusePath(backing, "/out", "/moved");
            await mkdirFusePath(backing, "/out");
          }
          yield bytes;
        }
      };
      return core.publish!(parent, name, input(), options);
    };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const run = async (args: string[]) => {
    let stderr = "";
    const result = await createTarCommand().execute({ command: "tar", args, fs: view, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stderr };
  };
  assert.equal((await run(["cf", "archive.tar", "note"])).exitCode, 0);
  move = true;
  const result = await run(["xf", "archive.tar", "-C", "/out"]);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /EAGAIN/u);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/moved/note")), "original bytes");
  assert.deepEqual(await readFuseDirectory(backing, "/out"), []);
});

for (const operation of ["create", "extract", "append"] as const) {
  test(`tar ${operation} rejects file output over budget without changing its destination`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/note", new TextEncoder().encode("archive bytes"));
    await mkdirFusePath(backing, "/out");
    await writeFuseFile(backing, "/out/note", new TextEncoder().encode("original bytes"));
    const run = async (args: string[], registerCleanup?: CommandContext["registerCleanup"]) => {
      let stderr = "";
      const result = await createTarCommand().execute({ command: "tar", args, fs: backing, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        ...(registerCleanup === undefined ? {} : { registerCleanup }),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stderr };
    };
    assert.equal((await run(["cf", "archive.tar", "note"])).exitCode, 0);
    const original = await readFuseFile(backing, "/archive.tar");
    const registerCleanup: NonNullable<CommandContext["registerCleanup"]> = () => {};
    bindFileOutputBudget({ registerCleanup }, () => ({ async write() { throw undefined; } }));
    const args = operation === "extract" ? ["xf", "archive.tar", "-C", "/out"]
      : [operation === "create" ? "cf" : "rf", "archive.tar", "note"];
    const result = await run(args, registerCleanup);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.deepEqual(await readFuseFile(backing, "/archive.tar"), original);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/out/note")), "original bytes");
  });
}
