import { mkdirFusePath, readFuseFile, readlinkFusePath, removeFusePath, statFusePath, symlinkFusePath, type FuseFileHandle, type FuseFileSystem, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { CommandRegistry, FsError, toByteSource, type ByteSink, type CommandContext } from "../../src/contracts/index.js";

import { filesystemCommands } from "../../src/commands/filesystem.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { createAgentCommands } from "../../src/plugins/index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const originalIterator = Set.prototype[Symbol.iterator];

async function execute(
  fs: FuseFileSystem, command: "cp" | "ls" | "rm", args: readonly string[],
  signal = new AbortController().signal, stdout?: ByteSink, maxDepth?: number,
) {
  let text = "", diagnostic = "";
  const context: CommandContext = {
    command, args, fs: fs, cwd: "/", env: {}, signal, stdin: toByteSource(new Uint8Array()),
    stdout: stdout ?? { async write(chunk) { text += decoder.decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += decoder.decode(chunk); } },
  };
  const result = await filesystemCommands(8, maxDepth).find(definition => definition.name === command)!.execute(context);
  return { ...result, stdout: text, stderr: diagnostic };
}

// Seed retained native directories directly so deep traversal does not spend
// its setup time repeatedly resolving the complete pathname.
async function chainHost(lastDirectory: number, context: TestContext) {
  const fs = createMemoryFuseFileSystem();
  const core = { ...fs };
  context.after(() => core.destroy());
  const counts = { reads: 0, deepestRead: -1, copies: 0, opens: 0, closes: 0, mkdirs: 0, deepestHeader: -1, outputBytes: 0 };
  const source = await core.mkdir!(core.root, encoder.encode("source"), 0o755);
  const target = await core.mkdir!(core.root, encoder.encode("target"), 0o755);
  const targetSource = await core.mkdir!(target.ino, encoder.encode("source"), 0o755);
  const depths = new Map<FuseInode, number>([[source.ino, 0]]);
  let sourceParent = source.ino, targetParent = targetSource.ino;
  for (let depth = 1; depth <= lastDirectory; depth++) {
    const child = await core.mkdir!(sourceParent, encoder.encode("n"), 0o755);
    sourceParent = child.ino;
    depths.set(sourceParent, depth);
    if (depth <= 8) targetParent = (await core.mkdir!(targetParent, encoder.encode("n"), 0o755)).ino;
  }
  const leaf = await core.create!(sourceParent, encoder.encode("file"), { flag: "wx" });
  await core.write!(leaf.ino, leaf.fh, 0n, encoder.encode("x"));
  await core.release(leaf.ino, leaf.fh);
  const readdir = core.readdir.bind(core), open = core.open.bind(core), release = core.release.bind(core);
  const write = core.write!.bind(core), mkdir = core.mkdir!.bind(core);
  const readers = new Set<FuseFileHandle>();
  core.readdir = async (inode, handle, offset, maxEntries, options) => {
    const depth = depths.get(inode);
    if (depth !== undefined && offset === 0n) {
      counts.reads++;
      counts.deepestRead = Math.max(counts.deepestRead, depth);
      assert.equal(maxEntries, 9, "one extra native entry detects overflow");
    }
    return readdir(inode, handle, offset, maxEntries, options);
  };
  core.open = async (inode, options) => {
    const handle = await open(inode, options);
    if (options?.access === "read" && (await core.getattr(inode, handle)).type === "file") { counts.opens++; readers.add(handle); }
    return handle;
  };
  core.release = async (inode, handle) => {
    if (readers.delete(handle)) counts.closes++;
    await release(inode, handle);
  };
  core.write = async (...args) => {
    const written = await write(...args);
    assert.deepEqual(args[3], encoder.encode("x"));
    if (written > 0) counts.copies++;
    return written;
  };
  core.mkdir = async (...args) => { counts.mkdirs++; return mkdir(...args); };
  const stdout: ByteSink = {
    async write(chunk) {
      counts.outputBytes += chunk.byteLength;
      const text = decoder.decode(chunk).trim();
      if (text.endsWith(":")) counts.deepestHeader = Math.max(counts.deepestHeader, (text.length - 1 - "/source".length) / 2);
    },
  };
  return { fs: core, backing: fs, core, counts, stdout, depths };
}

for (const command of ["ls", "cp"] as const) {
  for (const directories of [4, 8, 16]) {
    test(`${command} keeps active ancestors without copying a ${directories}-directory chain`, async () => {
      const fs = createMemoryFuseFileSystem();
      const leaf = "/source" + "/n".repeat(directories - 1);
      await mkdirFusePath(fs, leaf, { recursive: true });
      await writeFuseFile(fs, leaf + "/file", encoder.encode("x"));
      let copiedMembers = 0;
      Set.prototype[Symbol.iterator] = function (this: Set<unknown>) {
        if (this.values().next().value === "/source") copiedMembers += this.size;
        return originalIterator.call(this);
      };
      try {
        const result = await execute(fs, command, command === "ls" ? ["-R", "/source"] : ["-r", "/source", "/target"]);
        assert.equal(result.exitCode, 0, result.stderr);
        const observed = copiedMembers;
        new Set(new Set(["/source", "/source/n"]));
        assert.equal(copiedMembers, observed + 2, "the observer must detect an actual ancestor copy");
        assert.equal(observed, 0, "ancestor membership must not be copied on descent");
      } finally { Set.prototype[Symbol.iterator] = originalIterator; }
    });
  }

  for (const lastDirectory of [7, 8, 9]) {
    test(`${command} admits directory depth ${lastDirectory} against an explicit 8 bound`, async context => {
      const { fs, counts, stdout } = await chainHost(lastDirectory, context);
      const result = await execute(fs, command, command === "ls" ? ["-R", "/source"] : ["-r", "/source", "/target"], undefined, stdout, 8);
      const accepted = lastDirectory <= 8;
      assert.equal(result.exitCode, accepted ? 0 : 1, result.stderr);
      if (!accepted) assert.match(result.stderr, new RegExp(`${command}.*depth limit.*8`, "u"));
      else assert.equal(result.stderr, "");
      assert.equal(counts.deepestRead, Math.min(lastDirectory, 8));
      assert.equal(counts.reads, (Math.min(lastDirectory, 8) + 1) * (command === "cp" ? 2 : 1));
      assert.equal(counts.copies, command === "cp" && accepted ? 1 : 0, "files directly inside the deepest admitted directory remain allowed");
      assert.equal(counts.opens, counts.copies);
      assert.equal(counts.closes, counts.opens, "every retained file reader is closed");
      assert.equal(counts.mkdirs, 0, "the over-depth target must not be created");
      if (command === "ls") assert.equal(counts.deepestHeader, Math.min(lastDirectory, 8));
    });
  }
}

test("recursive ancestor instrumentation restores the original Set iterator", () => {
  assert.equal(Set.prototype[Symbol.iterator], originalIterator);
});

test("recursive listing has no default depth quota", async context => {
  const { fs, counts, stdout } = await chainHost(1025, context);
  const result = await execute(fs, "ls", ["-R", "/source"], undefined, stdout);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(counts.deepestRead, 1025);
});

test("recursive depth quotas reject invalid values", () => {
  for (const value of [-1, NaN, 1.5]) assert.throws(() => filesystemCommands(undefined, value), RangeError);
});

test("standard and agent command factories forward recursive depth quotas", async () => {
  for (const commands of [
    createStandardCommands({ maxRecursiveDirectoryDepth: 0 }),
    createAgentCommands({ maxRecursiveDirectoryDepth: 0 }),
    createAgentCommands({ maxRecursiveDirectoryDepth: 0, metadata: {} }),
  ]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/source/n", { recursive: true });
    const shell = new Shell({ fs: fs, commands: new CommandRegistry(commands) });
    try {
      const result = await shell.exec("ls -R /source");
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /depth limit exceeded/);
      const removed = await shell.exec("rm -r /source");
      assert.equal(removed.exitCode, 1);
      assert.equal((await statFusePath(fs, "/source/n")).type, "directory");
    } finally { await shell.dispose(); }
  }
});

for (const maxDepth of [0, 1, Infinity]) {
  for (const [path, source] of [
    ["direct", undefined],
    ["optimized", "rm -rf /source"],
    ["middleware", "rm -rf /source"],
    ["substitution", "out=$(rm -rf /source)"],
    ["redirected substitution", "out=$(rm -rf /source < /input)"],
    ["here-string substitution", "out=$(rm -rf /source <<< '')"],
    ["piped substitution", "out=$(printf '' | rm -rf /source)"],
  ] as const) {
    test(`rm -rf respects depth ${maxDepth} through ${path} execution`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/source/n", { recursive: true });
      await writeFuseFile(fs, "/source/n/file", encoder.encode("retained"));
      await writeFuseFile(fs, "/input", new Uint8Array());
      const shell = new Shell({ fs: fs, commands: new CommandRegistry(createStandardCommands({ maxRecursiveDirectoryDepth: maxDepth })) });
      if (path === "middleware") shell.use(async (_context, next) => next());
      try {
        const result = source === undefined
          ? await execute(fs, "rm", ["-rf", "/source"], undefined, undefined, maxDepth)
          : await shell.exec(source);
        assert.equal(result.exitCode, maxDepth === 0 ? 1 : 0, result.stderr);
        assert.equal(result.stdout, "");
        if (maxDepth === 0) {
          assert.notEqual(result.stderr, "");
          assert.deepEqual(await readFuseFile(fs, "/source/n/file"), encoder.encode("retained"));
        } else {
          assert.equal(result.stderr, "");
          await assert.rejects(statFusePath(fs, "/source"), { code: "ENOENT" });
        }
      } finally { await shell.dispose(); }
    });
  }
}

test("cp depth refusal retains an earlier copied file and verbose output after preflight retry", async context => {
  const { fs, counts } = await chainHost(9, context);
  await writeFuseFile(fs, "/source/file", encoder.encode("x"));
  counts.copies = 0;
  const result = await execute(fs, "cp", ["-rv", "/source", "/target"], undefined, undefined, 8);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /cp.*depth limit.*8/u);
  assert.equal(result.stdout, "'/source/file' -> '/target/source/file'\n" +
    Array.from({ length: 9 }, (_, index) => {
      const path = "/source" + "/n".repeat(8 - index);
      return `'${path}' -> '/target${path}'\n`;
    }).join(""));
  assert.equal(counts.copies, 1);
  assert.equal(counts.opens, 1);
  assert.equal(counts.closes, 1);
  assert.equal(counts.reads, 18);
  assert.equal(counts.mkdirs, 0);
});

for (const command of ["ls", "cp"] as const) {
  test(`${command} public Shell/registry traversal permits sibling aliases and fresh operands`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/source");
    await mkdirFusePath(fs, "/shared");
    await mkdirFusePath(fs, "/target");
    const bytes = new Uint8Array([0, 255, 128, 10]);
    await writeFuseFile(fs, "/shared/file", bytes);
    await symlinkFusePath(fs, "/shared", "/source/a");
    await symlinkFusePath(fs, "/shared", "/source/b");
    const shell = new Shell({ fs: fs, commands: new CommandRegistry(filesystemCommands(8)) });
    context.after(() => shell.dispose());
    const result = await shell.exec(command === "ls" ? "ls -RL /source /source" : "cp -rL /source /target");
    assert.equal(result.exitCode, 0, result.stderr);
    if (command === "ls") {
      assert.equal(result.stdout, "/source:\na\nb\n\n/source/a:\nfile\n\n/source/b:\nfile\n\n/source:\na\nb\n\n/source/a:\nfile\n\n/source/b:\nfile\n");
    } else {
      for (const alias of ["a", "b"]) assert.deepEqual(await readFuseFile(fs, `/target/source/${alias}/file`), bytes);
      const repeated = await shell.exec("cp -rL /source/a /source/b /target");
      assert.equal(repeated.exitCode, 0, repeated.stderr);
      for (const alias of ["a", "b"]) assert.deepEqual(await readFuseFile(fs, `/target/${alias}/file`), bytes);
    }
  });

  test(`${command} retains cycle diagnostics and earlier effects through public Shell execution`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/source");
    await writeFuseFile(fs, "/source/a", encoder.encode("kept"));
    await symlinkFusePath(fs, ".", "/source/z");
    const core = fs, read = core.readdir.bind(core);
    let reads = 0;
    core.readdir = async (...args) => { if (args[2] === 0n) reads++; return read(...args); };
    const shell = new Shell({ fs: fs, commands: new CommandRegistry(filesystemCommands(8)) });
    context.after(() => shell.dispose());
    const result = await shell.exec(command === "ls" ? "ls -RL /source" : "cp -rvL /source /target");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ELOOP/u);
    assert.doesNotMatch(result.stderr, /depth limit/u);
    assert.equal(reads, command === "cp" ? 2 : 1, "cp must retry ordinary preflight failures in its effectful walk");
    if (command === "cp") {
      assert.deepEqual(await readFuseFile(fs, "/target/a"), encoder.encode("kept"));
      assert.equal(result.stdout, "'/source/a' -> '/target/a'\n'/source' -> '/target'\n");
    } else assert.equal(result.stdout, "/source:\na\nz\n");
  });

  test(`${command} keeps actual cycle error priority at the depth boundary`, async context => {
    const { fs, backing, counts, stdout } = await chainHost(9, context);
    const leaf = "/source" + "/n".repeat(9);
    await removeFusePath(backing, leaf, { recursive: true });
    await symlinkFusePath(backing, "/source", leaf);
    const result = await execute(fs, command, command === "ls" ? ["-RL", "/source"] : ["-rL", "/source", "/target"], undefined, stdout);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ELOOP/u);
    assert.doesNotMatch(result.stderr, /depth limit/u);
    assert.equal(counts.deepestRead, 8);
    assert.equal(counts.mkdirs, 0);
  });

  test(`${command} preserves falsey cancellation ahead of depth refusal`, async context => {
    const { fs, counts, stdout, depths } = await chainHost(9, context);
    const controller = new AbortController();
    const core = fs, lookup = core.lookup.bind(core);
    core.lookup = async (...args) => {
      const result = await lookup(...args);
      if (depths.get(result.ino) === 9) controller.abort(false);
      return result;
    };
    await assert.rejects(execute(fs, command, command === "ls" ? ["-R", "/source"] : ["-r", "/source", "/target"], controller.signal, stdout), error => Object.is(error, false));
    assert.equal(counts.deepestRead, 8);
    assert.equal(counts.mkdirs, 0);
  });

  test(`${command} waits for output backpressure before advancing the walk`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/source");
    await writeFuseFile(fs, "/source/a", encoder.encode("a"));
    await writeFuseFile(fs, "/source/b", encoder.encode("b"));
    const core = fs, read = core.readdir.bind(core), write = core.write!.bind(core);
    let reads = 0, copies = 0, writes = 0;
    core.readdir = async (...args) => { if (args[2] === 0n) reads++; return read(...args); };
    core.write = async (...args) => { const result = await write(...args); if (result > 0) copies++; return result; };
    let markEntered!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { markEntered = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const work = execute(fs, command, command === "ls" ? ["-R", "/source"] : ["-rv", "/source", "/target"], undefined, {
      async write() {
        if (++writes === 1) { markEntered(); await blocked; }
      },
    });
    try {
      await entered;
      assert.equal(reads, command === "cp" ? 2 : 0);
      assert.equal(copies, command === "cp" ? 1 : 0);
      assert.equal(writes, 1);
    } finally { release(); }
    const result = await work;
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(copies, command === "cp" ? 2 : 0);
    if (command === "cp") for (const name of ["a", "b"]) {
      assert.deepEqual(await readFuseFile(fs, `/target/${name}`), encoder.encode(name));
    }
  });

  for (const failure of ["read", "cancel"] as const) {
    test(`${command} releases active ancestors after ${failure}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/source/child", { recursive: true });
      const controller = new AbortController();
      const core = fs, read = core.readdir.bind(core);
      const source = await core.lookup(core.root, encoder.encode("source"));
      const child = await core.lookup(source.ino, encoder.encode("child"));
      core.readdir = async (...args) => {
        if (args[0] === child.ino && failure === "read") throw new FsError("EIO");
        return read(...args);
      };
      const active: Set<unknown>[] = [];
      registerYieldCheckpoint(controller.signal, () => {
        if (failure === "cancel" && active.some(ancestors => ancestors.has("/source") && ancestors.has("/source/child"))) controller.abort(false);
      });
      const add = Set.prototype.add;
      Set.prototype.add = function (value: unknown) {
        const result = add.call(this, value);
        if (value === "/source") active.push(this);
        return result;
      };
      try {
        const work = execute(fs, command, command === "ls" ? ["-R", "/source"] : ["-r", "/source", "/target"], controller.signal);
        if (failure === "cancel") await assert.rejects(work, error => Object.is(error, false));
        else {
          const result = await work;
          assert.equal(result.exitCode, 1);
          assert.match(result.stderr, /EIO/u);
        }
        assert.equal(active.length, command === "cp" && failure === "read" ? 2 : 1);
        assert.ok(active.every(ancestors => ancestors.size === 0), "every acquired active path must unwind");
      } finally { Set.prototype.add = add; }
    });
  }

  for (const reason of [false, null, 0, ""]) {
    test(`${command} retains queued cancellation identity ${JSON.stringify(reason)} at the first directory yield`, async context => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/source/child", { recursive: true });
      const controller = new AbortController();
      const core = fs, read = core.readdir.bind(core);
      let reads = 0;
      let abort: ReturnType<typeof setImmediate> | undefined;
      context.after(() => { if (abort) clearImmediate(abort); });
      core.readdir = async (...args) => {
        const entries = await read(...args);
        if (++reads === 1) abort = setImmediate(() => controller.abort(reason));
        return entries;
      };
      await assert.rejects(execute(fs, command, command === "ls" ? ["-R", "/source"] : ["-r", "/source", "/target"], controller.signal), error => Object.is(error, reason));
      assert.equal(reads, 1);
    });
  }
}

test("cp preserves top-level/default nested symlink policy, -L, -P, and -H", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/source/deep", { recursive: true });
  await writeFuseFile(fs, "/source/deep/file", encoder.encode("payload"));
  await symlinkFusePath(fs, "deep", "/source/link");
  await symlinkFusePath(fs, "source", "/alias");
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(filesystemCommands(8)) });
  context.after(() => shell.dispose());
  for (const source of ["cp -r /alias /default", "cp -r /source /default-nested", "cp -rL /alias /followed", "cp -rP /alias /preserved"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.equal(await readlinkFusePath(fs, "/default"), "source");
  assert.equal((await statFusePath(fs, "/default-nested", {followFinal:false})).type, "directory");
  assert.equal(await readlinkFusePath(fs, "/default-nested/link"), "deep");
  assert.equal((await statFusePath(fs, "/followed/link", {followFinal:false})).type, "directory");
  assert.equal(await readlinkFusePath(fs, "/preserved"), "source");
  const commandLine = await shell.exec("cp -rH /alias /command-line");
  assert.equal(commandLine.exitCode, 0, commandLine.stderr);
  assert.equal((await statFusePath(fs, "/command-line", {followFinal:false})).type, "directory");
  assert.equal(await readlinkFusePath(fs, "/command-line/link"), "deep");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/command-line/deep/file")), "payload");
});

test("cp verbose output stays postorder and ls recursive output keeps reverse sibling ordering", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/source/a", { recursive: true });
  await mkdirFusePath(fs, "/source/z");
  await writeFuseFile(fs, "/source/a/file", encoder.encode("a"));
  await writeFuseFile(fs, "/source/z/file", encoder.encode("z"));
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(filesystemCommands(8)) });
  context.after(() => shell.dispose());
  const copied = await shell.exec("cp -rv /source /target");
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.equal(copied.stdout, "'/source/a/file' -> '/target/a/file'\n'/source/a' -> '/target/a'\n'/source/z/file' -> '/target/z/file'\n'/source/z' -> '/target/z'\n'/source' -> '/target'\n");
  const listed = await shell.exec("ls -Rr /source");
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "/source:\nz\na\n\n/source/z:\nfile\n\n/source/a:\nfile\n");
  const directoryOnly = await shell.exec("ls -Rd /source");
  assert.equal(directoryOnly.exitCode, 0, directoryOnly.stderr);
  assert.equal(directoryOnly.stdout, "/source\n");
});
