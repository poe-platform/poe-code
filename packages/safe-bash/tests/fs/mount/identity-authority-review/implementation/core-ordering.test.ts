import assert from "node:assert/strict";
import test from "node:test";
import { filesystemCommands } from "../../../../../src/commands/filesystem.js";
import { FsError } from "../../../../../src/contracts/errors.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "../../../../../src/contracts/io.js";
import { MemoryFileSystem } from "../../../../../src/fs/memory/index.js";
import { createMountFileSystem } from "../../../../../src/fs/mount/index.js";
import { bytes } from "./support.js";

async function run(name: "cp" | "mv", args: string[], filesystem: FuseFileSystem) {
  const output: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  const command = filesystemCommands().find(candidate => candidate.name === name)!;
  const result = await command.execute({ command: name, args, fs: filesystem, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(data) { output.push(data.slice()); } }, stderr: { async write(data) { errors.push(data.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() };
}

test("current core cp -P: unscoped source symlink across two aliases is never unlinked", async () => {
  const base = new MemoryFileSystem();
  await base.writeFile("/data", bytes("preserved binary\u0000"));
  await base.symlink("data", "/link");
  const mounted = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/first": base, "/second": base } });
  const observed = mounted.fuse!;
  const mutations: string[] = [];
  observed.unlink = async () => { mutations.push("unlink"); assert.fail("must preserve alias"); };
  observed.symlink = async () => { mutations.push("symlink"); assert.fail("must preserve alias"); };
  const result = await run("cp", ["-P", "/first/link", "/second/link"], observed);
  assert.equal(result.exitCode, 1);
  assert.notEqual(result.stderr, "");
  assert.deepEqual(mutations, []);
  assert.equal(await base.readlink("/link"), "data");
  assert.deepEqual(await base.readFile("/data"), bytes("preserved binary\u0000"));
  assert.deepEqual((await base.readdir("/")).map(entry => entry.name).sort(), ["data", "link"]);
});

test("current core EXDEV mv: a known hardlink alias returns GNU status1 without copy or unlink", async () => {
  const base = new MemoryFileSystem();
  await base.writeFile("/source", bytes("alias sentinel\u0000"));
  await base.link("/source", "/target");
  const effects: string[] = [];
  const filesystem = base.fuse!;
  filesystem.rename = async () => { effects.push("rename:EXDEV"); throw new FsError("EXDEV"); };
  filesystem.publish = async () => { effects.push("copy"); assert.fail("must preserve alias"); };
  filesystem.unlink = async () => { effects.push("remove"); assert.fail("must preserve alias"); };
  const result = await run("mv", ["/source", "/target"], filesystem);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /same file/u);
  assert.deepEqual(effects, []);
  assert.deepEqual(await base.readFile("/source"), bytes("alias sentinel\u0000"));
  assert.deepEqual(await base.readFile("/target"), bytes("alias sentinel\u0000"));
  assert.deepEqual((await base.readdir("/")).map(entry => entry.name), ["source", "target"]);
});

for (const publication of ["success", "partial-failure", "unknown"] as const) {
  for (const existing of [false, true]) test(`native EXDEV mv ${publication}, existing=${existing}: removal follows guarded publication`, async () => {
    const base = new MemoryFileSystem();
    await base.writeFile("/source", bytes("source sentinel"));
    if (existing) await base.writeFile("/target", bytes("target sentinel"));
    await base.writeFile("/keep", bytes("keep sentinel"));
    const events: string[] = [];
    const filesystem = base.fuse!;
    const publish = filesystem.publish!.bind(filesystem), unlink = filesystem.unlink!.bind(filesystem);
    filesystem.rename = async () => { events.push("EXDEV"); throw new FsError("EXDEV"); };
    filesystem.publish = async (parent, name, source, options) => {
      assert.equal(options.expected === null, !existing);
      events.push("copy:start");
      if (publication === "partial-failure") {
        for await (const chunk of source) { assert.ok(chunk.length > 0); break; }
        events.push("copy:failed");
        throw new FsError("EIO");
      }
      const entry = await publish(parent, name, source, options);
      events.push("copy:complete");
      return entry;
    };
    filesystem.unlink = async (parent, name, options) => {
      assert.ok(options?.expected);
      events.push(`remove:/${new TextDecoder().decode(name)}`);
      return unlink(parent, name, options);
    };
    if (publication === "unknown") {
      const lookup = filesystem.lookup.bind(filesystem);
      filesystem.lookup = async (...args) => {
        const entry = await lookup(...args);
        const { revision: ignored, ...attr } = entry.attr;
        return { ...entry, attr };
      };
    }
    const result = await run("mv", ["/source", "/target"], filesystem);
    assert.equal(result.stdout, "");
    if (publication === "success") {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(events, ["EXDEV", "copy:start", "copy:complete", "remove:/source"]);
      await assert.rejects(base.lstat("/source"), { code: "ENOENT" });
      assert.deepEqual(await base.readFile("/target"), bytes("source sentinel"));
    } else {
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, publication === "unknown" ? /conditional removal receipt/u : /EIO/u);
      assert.deepEqual(events, publication === "unknown" ? ["EXDEV"] : ["EXDEV", "copy:start", "copy:failed"]);
      assert.deepEqual(await base.readFile("/source"), bytes("source sentinel"));
      if (existing) assert.deepEqual(await base.readFile("/target"), bytes("target sentinel"));
      else await assert.rejects(base.lstat("/target"), { code: "ENOENT" });
    }
    assert.deepEqual(await base.readFile("/keep"), bytes("keep sentinel"));
    assert.deepEqual((await base.readdir("/")).map(entry => entry.name), publication === "success" ? ["keep", "target"] : existing ? ["keep", "source", "target"] : ["keep", "source"]);
  });
}
