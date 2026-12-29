import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueBytes, shellValueFromBytes, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

// GNU find 4.9.0: directory and filename octets are copied unchanged by -print0.
// Each row is a complete path; no native command is needed to replay the case.
const directory = Buffer.from([47, 100, 47, 255]);
const leaf = Buffer.concat([directory, Buffer.from([47, 254])]);
const unicode = Buffer.from("/d/é😀");

// The memory backend is UTF-8-only. Expose two native byte names over its inodes.
async function fixture() {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/d/ff", { recursive: true });
  await writeFuseFile(backing, "/d/ff/fe", Uint8Array.of(7));
  await writeFuseFile(backing, "/d/é😀", Uint8Array.of(8));
  const fs: FuseFileSystem = { ...backing,
    lookup(parent, name, options) {
      return backing.lookup(parent, name.length === 1 && name[0]! >= 254 ? Buffer.from(name[0]!.toString(16)) : name, options);
    },
    unlink(parent, name, options) {
      return backing.unlink!(parent, name.length === 1 && name[0]! >= 254 ? Buffer.from(name[0]!.toString(16)) : name, options);
    },
    async readdir(...args) {
      const page = await backing.readdir(...args);
      return { ...page, entries: page.entries.map(entry => {
        const name = Buffer.from(entry.name).toString();
        return name === "ff" || name === "fe" ? { ...entry, name: Uint8Array.of(parseInt(name, 16)) } : entry;
      }) };
    },
  };
  return { fs, backing };
}

for (const suffix of ["/", "///"]) {
  for (const action of ["-printf", "-fprintf"]) {
    test(`find formats a byte root basename with ${suffix} through ${action}`, async t => {
      const { fs } = await fixture();
      t.after(() => fs.destroy());
      const root = Buffer.concat([directory, Buffer.from(suffix)]);
      const values = createCommandArguments([
        shellValueFromBytes(root), "-maxdepth", "0", "-name", shellValueFromBytes(Uint8Array.of(255)),
        action, ...(action === "-fprintf" ? ["/selection"] : []), "%f|%4f|%-4f|%.1f|%.2f|%.3f|%h\\0",
      ]);
      const writes: Uint8Array[] = [];
      let stderr = "";
      const result = await createFindCommand().execute({
        command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { writes.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const expected = Buffer.from("ff2f7c2020ff2f7cff2f20207cff7cff2f7cff2f7c2f6400", "hex");
      if (action === "-fprintf") {
        assert.equal(Buffer.concat(writes).length, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/selection")), expected);
      } else assert.deepEqual(Buffer.concat(writes), expected);
    });
  }
}

for (const root of [Buffer.from("/d//"), Buffer.concat([directory, Buffer.from("//")])]) {
  for (const action of ["print0", "printf", "path", "collapsed path", "regex"]) {
    test(`find preserves trailing slashes in byte names: ${root.toString("hex")} ${action}`, async context => {
      const { fs } = await fixture();
      context.after(() => fs.destroy());
      const relative = root.equals(Buffer.from("/d//")) ? Buffer.from([255, 47, 254]) : Buffer.from([254]);
      const display = Buffer.concat([root, relative]);
      const expression = action === "printf" ? ["-printf", "%p|%P|%H\\0"]
        : action === "print0" ? ["-print0"]
        : [action === "regex" ? "-regex" : "-path", shellValueFromBytes(action === "collapsed path" ? leaf : display), "-print0"];
      const values = createCommandArguments([shellValueFromBytes(root), "-mindepth", "1", "-name", shellValueFromBytes(Uint8Array.of(254)), ...expression]);
      const writes: Uint8Array[] = [];
      let stderr = "";
      const result = await createFindCommand().execute({
        command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { writes.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const expected = action === "collapsed path" ? Buffer.alloc(0)
        : action === "printf" ? Buffer.concat([display, Buffer.from("|"), relative, Buffer.from("|"), root, Buffer.from([0])])
        : Buffer.concat([display, Buffer.from([0])]);
      assert.deepEqual(Buffer.concat(writes), expected);
      assert.equal((await statFusePath(fs, new BytePath(leaf))).size, 1n);
    });
  }
}

for (const action of [[], ["-print"], ["-print0"], ["-printf", "%p\\0"], ["-size", "1c", "-print0"]]) {
  test(`find preserves byte names through ${action.join(" ") || "implicit print"}`, async context => {
    const { fs } = await fixture();
    context.after(() => fs.destroy());
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const writes: Uint8Array[] = [];
    let stderr = "";
    const result = await createFindCommand().execute({
      command: "find", args: ["/d", ...action], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { writes.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const paths = action[0] === "-size" ? [unicode, leaf] : [Buffer.from("/d"), unicode, directory, leaf];
    const delimiter = action.length && action[0] !== "-print" ? 0 : 10;
    assert.deepEqual(Buffer.concat(writes), Buffer.concat(paths.flatMap(path => [path, Buffer.from([delimiter])])));
    assert.equal((await statFusePath(fs, new BytePath(leaf))).size, 1n);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  });
}

test("find byte directories retain limits and release directory handles", async context => {
  const { fs, backing } = await fixture();
  context.after(() => fs.destroy());
  await symlinkFusePath(backing, "/d", "/d/link");
  const opendir = context.mock.method(fs, "opendir");
  const releasedir = context.mock.method(fs, "releasedir");
  let stderr = "";
  const writes: Uint8Array[] = [];
  const result = await createFindCommand({ limits: { maxDirectoryEntries: 1 } }).execute({
    command: "find", args: ["/d", "-print0"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { writes.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /EFBIG/);
  assert.deepEqual(Buffer.concat(writes), Buffer.from("/d\0"));
  assert.equal(opendir.mock.callCount(), releasedir.mock.callCount());
});

for (const follow of ["-P", "-L"]) test(`find traverses native symlink names with ${follow}`, async context => {
  const { fs, backing } = await fixture();
  context.after(() => fs.destroy());
  await symlinkFusePath(backing, "/d/ff", "/link");
  // The symlink target is a native byte path too.
  fs.readlink = async () => directory;
  const writes: Uint8Array[] = [];
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: [follow, "/link", "-print0"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { writes.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.concat(writes), follow === "-P" ? Buffer.from("/link\0") : Buffer.concat([Buffer.from("/link\0/link/"), Buffer.from([254, 0])]));
});

for (const terminator of [";", "+"]) test(`find forwards byte filenames to -exec ${terminator}`, async context => {
  const { fs } = await fixture();
  context.after(() => fs.destroy());
  const received: Uint8Array[] = [];
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: ["/d", "-type", "f", "-exec", "probe", "{}", terminator], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(_command, _args, options) {
      received.push(...options!.argumentValues!.values.map(value => shellValueBytes(value)));
      return { exitCode: 0 };
    },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(received.map(bytes => Buffer.from(bytes)), [unicode, leaf]);
});

test("find byte operands, matching and deletion do not alias replacement-character names", async context => {
  const { fs, backing } = await fixture();
  context.after(() => fs.destroy());
  await writeFuseFile(backing, "/d/ff/�", Uint8Array.of(9, 10));
  const values = createCommandArguments([shellValueFromBytes(directory), "-name", shellValueFromBytes(Uint8Array.of(254)), "-delete"]);
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  await assert.rejects(statFusePath(fs, new BytePath(leaf)), { code: "ENOENT" });
  assert.equal((await statFusePath(backing, "/d/ff/�")).size, 2n);
});

test("find releases byte directory handles on cancellation", async context => {
  const { fs } = await fixture();
  context.after(() => fs.destroy());
  const controller = new AbortController();
  const read = fs.readdir;
  fs.readdir = async (...args) => { const page = await read(...args); controller.abort(); return page; };
  const open = context.mock.method(fs, "opendir"), close = context.mock.method(fs, "releasedir");
  const invocation: CommandContext = {
    command: "find", args: ["/d", "-print0"], cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  await assert.rejects(async () => createFindCommand().execute(invocation), error => error === controller.signal.reason);
  assert.equal(open.mock.callCount(), close.mock.callCount());
});

test("find printf slices native path fields without decoding their bytes", async context => {
  const { fs } = await fixture();
  context.after(() => fs.destroy());
  const values = createCommandArguments([shellValueFromBytes(directory), "-type", "f", "-printf", "%f\0%h\0%P\0%H\0"]);
  const writes: Uint8Array[] = [];
  let stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { writes.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.concat(writes), Buffer.concat([Buffer.from([254, 0]), directory, Buffer.from([0, 254, 0]), directory, Buffer.from([0])]));
});

for (const rawParent of [false, true]) test(`find execdir preserves native basenames with raw parent=${rawParent}`, async context => {
  const { fs } = await fixture();
  context.after(() => fs.destroy());
  const values = createCommandArguments([shellValueFromBytes(rawParent ? leaf : directory), "-maxdepth", "0", "-execdir", "probe", "{}", ";"]);
  const calls: { cwd: string; bytes: Uint8Array }[] = [];
  let stderr = "";
  const result = await createFindCommand({ async execute(child) {
    calls.push({ cwd: child.cwd, bytes: shellValueBytes(child.argumentValues!.values[0]!) });
    return { exitCode: 0 };
  } }).execute({
    command: "find", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  if (rawParent) {
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /UTF-8 working directory/);
    assert.deepEqual(calls, []);
  } else {
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(calls, [{ cwd: "/d", bytes: Uint8Array.of(46, 47, 255) }]);
  }
});
