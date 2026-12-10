import { statFusePath, type FuseFileHandle, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Shell, ShellLimitError, cloudflareWorkerLimits } from "../../src/shell/index.js";
import { archiveCommands, type ArchiveCommandsOptions } from "../../src/commands/archive/index.js";
import { agentCommands } from "../../src/plugins/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";


async function streamingArchive(t: TestContext, size: number, actualSize = size, backingSize = 64 * 1024) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input.zip", new Uint8Array());
  const observed = { opened: 0, bytes: 0, closed: 0 };
  const fs = memory;
  const archives = new Set<FuseInode>(), slabs = new Map<FuseFileHandle, Uint8Array>();
  const lookup = fs.lookup.bind(fs), getattr = fs.getattr.bind(fs), open = fs.open.bind(fs);
  const read = fs.read.bind(fs), release = fs.release.bind(fs), fileInfo = fs.fileInfo!.bind(fs);
  fs.lookup = async (parent, name, options) => {
    const entry = await lookup(parent, name, options);
    if (parent === fs.root && new TextDecoder().decode(name) === "input.zip") archives.add(entry.ino);
    return archives.has(entry.ino) ? { ...entry, attr: { ...entry.attr, size: BigInt(size) } } : entry;
  };
  fs.getattr = async (ino, fh, options) => {
    const stat = await getattr(ino, fh, options);
    return archives.has(ino) ? { ...stat, size: BigInt(size) } : stat;
  };
  fs.open = async (ino, options) => {
    const fh = await open(ino, options);
    if (archives.has(ino)) {
      observed.opened++;
      // A remote provider can reuse a small view of a larger backing slab.
      slabs.set(fh, new Uint8Array(backingSize).subarray(0, 64 * 1024));
    }
    return fh;
  };
  fs.fileInfo = (ino, fh, options) => slabs.has(fh) ? Promise.resolve({ seekable: false }) : fileInfo(ino, fh, options);
  fs.read = async (ino, fh, offset, maximum, options) => {
    const slab = slabs.get(fh);
    if (!slab) return read(ino, fh, offset, maximum, options);
    options?.signal?.throwIfAborted();
    const chunk = slab.subarray(0, Math.max(0, Math.min(slab.length, maximum, actualSize - Number(offset))));
    observed.bytes += chunk.length;
    return chunk;
  };
  fs.release = async (ino, fh) => {
    if (slabs.delete(fh)) observed.closed++;
    await release(ino, fh);
  };
  const shell = new Shell({ fs, limits: cloudflareWorkerLimits });
  t.after(() => shell.dispose());
  return { fs, shell, observed };
}

for (const plugin of [archiveCommands, agentCommands]) {
  for (const mode of ["-t", "-l", "-p"]) {
    test(`Worker ${plugin.name} unzip ${mode} rejects oversized metadata before reading`, async t => {
      const { shell, observed } = await streamingArchive(t, 40 * 1024 * 1024);
      shell.use(plugin());
      const result = await shell.exec(`unzip ${mode} /input.zip`);
      assert.equal(result.exitCode, 2, result.stderr);
      assert.deepEqual(observed, { opened: 0, bytes: 0, closed: 0 });
      assert.match(result.stderr, /archive byte limit exceeded/);
    });
  }
}

test("Worker unzip bounds a stream that grows beyond its admitted metadata and closes it", async t => {
  const { shell, observed } = await streamingArchive(t, 1024, 40 * 1024 * 1024);
  shell.use(archiveCommands());
  await assert.rejects(shell.exec("unzip -t /input.zip"), error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
  assert.ok(observed.bytes <= 4 * 1024 * 1024 + 64 * 1024, String(observed.bytes));
  assert.equal(observed.closed, 1);
});

test("a lower archive ceiling stops a growing stream before the shared input budget", async t => {
  const { shell, observed } = await streamingArchive(t, 1024, 8 * 1024 * 1024);
  shell.use(archiveCommands({ limits: { maxArchiveBytes: 2 * 1024 * 1024 } }));
  const result = await shell.exec("unzip -t /input.zip");
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /archive byte limit exceeded/);
  assert.ok(observed.bytes <= 2 * 1024 * 1024 + 64 * 1024);
  assert.equal(observed.closed, 1);
});

test("explicit archive ceilings reject metadata outside the Worker profile too", async t => {
  const { fs, observed } = await streamingArchive(t, 1024);
  const shell = new Shell({ fs }).use(archiveCommands({ limits: { maxArchiveBytes: 512 } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("unzip -t /input.zip");
  assert.equal(result.exitCode, 2);
  assert.equal(observed.opened, 0);
  assert.match(result.stderr, /archive byte limit exceeded/);
});

test("Worker limits cannot be raised by archive registration options", async t => {
  const { shell, observed } = await streamingArchive(t, 5 * 1024 * 1024);
  const options: ArchiveCommandsOptions = { limits: { maxArchiveBytes: 64 * 1024 * 1024 } };
  shell.use(archiveCommands(options));
  assert.equal((await shell.exec("unzip -t /input.zip")).exitCode, 2);
  assert.equal(observed.opened, 0);
});

test("Worker unzip accounts for a small view retaining a large provider slab", async t => {
  const { shell, observed } = await streamingArchive(t, 22, 22, 9 * 1024 * 1024);
  shell.use(archiveCommands());
  const result = await shell.exec("unzip -t /input.zip");
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /memory budget/);
  assert.equal(observed.closed, 1);
});

test("Worker unzip admits backing storage even for an empty producer chunk", async t => {
  const { shell, observed } = await streamingArchive(t, 0, 0, 9 * 1024 * 1024);
  shell.use(archiveCommands());
  const result = await shell.exec("unzip -t /input.zip");
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /memory budget/);
  assert.equal(observed.closed, 1);
});

test("Worker admits an exact-limit input without weakening the stream ceiling", async t => {
  const { shell, observed } = await streamingArchive(t, 4 * 1024 * 1024);
  shell.use(archiveCommands());
  const result = await shell.exec("unzip -t /input.zip");
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /missing end record/);
  assert.equal(observed.bytes, 4 * 1024 * 1024);
});

test("concurrent Worker invocations independently stop oversized growing streams", async t => {
  const fixtures = await Promise.all(Array.from({ length: 4 }, () => streamingArchive(t, 1024, 8 * 1024 * 1024)));
  await Promise.all(fixtures.map(async ({ shell, observed }) => {
    await assert.rejects(shell.use(archiveCommands()).exec("unzip -t /input.zip"), error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
    assert.ok(observed.bytes <= 4 * 1024 * 1024 + 64 * 1024);
    assert.equal(observed.closed, 1);
  }));
});

test("nested shell and literal invocations inherit Worker archive admission", async t => {
  const { shell, observed } = await streamingArchive(t, 5 * 1024 * 1024);
  shell.use(archiveCommands()).use({ name: "delegate", setup(host) {
    host.commands.register({ name: "delegate", execute(context) {
      return context.invoke!("unzip", ["-t", "/input.zip"]);
    } });
  } });
  for (const source of ["bash -c 'unzip -t /input.zip'", "eval 'unzip -t /input.zip'", "delegate"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.match(result.stderr, /archive byte limit exceeded/);
  }
  assert.equal(observed.opened, 0);
});

test("execution family overrides merge with Worker ceilings and remain local", async t => {
  const { shell, observed } = await streamingArchive(t, 1024);
  shell.use(archiveCommands());
  const capped = await shell.exec("unzip -t /input.zip", { limits: { commandLimits: { archive: { maxArchiveBytes: 512 } } } });
  assert.match(capped.stderr, /archive byte limit exceeded/);
  assert.equal(observed.opened, 0);
  const original = await shell.exec("unzip -t /input.zip");
  assert.match(original.stderr, /missing end record/);
  assert.equal(observed.bytes, 1024);
  const large = await streamingArchive(t, 5 * 1024 * 1024);
  large.shell.use(archiveCommands());
  const merged = await large.shell.exec("unzip -t /input.zip", { limits: { commandLimits: { archive: { maxMembers: 2 } } } });
  assert.match(merged.stderr, /archive byte limit exceeded/);
  assert.equal(large.observed.opened, 0);
});

test("non-Worker hosts retain configurable archive limits and per-exec Worker selection", async t => {
  const { fs, observed } = await streamingArchive(t, 5 * 1024 * 1024);
  for (const limits of [undefined, { maxArchiveBytes: 6 * 1024 * 1024 }]) {
    const shell = new Shell({ fs }).use(archiveCommands(limits ? { limits } : {}));
    t.after(() => shell.dispose());
    const before = observed.bytes;
    const capped = await shell.exec("unzip -t /input.zip", { limits: cloudflareWorkerLimits });
    assert.match(capped.stderr, /archive byte limit exceeded/);
    assert.equal(observed.bytes, before);
    const uncapped = await shell.exec("unzip -t /input.zip");
    assert.match(uncapped.stderr, /missing end record/);
    assert.equal(observed.bytes - before, 5 * 1024 * 1024);
  }
});

test("family limits are snapshotted and validated before invocation", async t => {
  const { fs, observed } = await streamingArchive(t, 1024);
  const archive = { maxArchiveBytes: 512 };
  const shell = new Shell({ fs, limits: { commandLimits: { archive } } }).use(archiveCommands());
  t.after(() => shell.dispose());
  archive.maxArchiveBytes = 2048;
  assert.match((await shell.exec("unzip -t /input.zip")).stderr, /archive byte limit exceeded/);
  assert.equal(observed.opened, 0);
  for (const invalid of [0, -1, NaN, -Infinity, 1.5]) {
    const limits = { commandLimits: { archive: { maxArchiveBytes: invalid } } };
    assert.throws(() => new Shell({ fs, limits }), RangeError);
    await assert.rejects(shell.exec(":", { limits }), RangeError);
  }
});

test("an independent archive ceiling preserves the registered stream chunk size", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.zip", new Uint8Array(22));
  const requested: number[] = [];
  const native = fs, read = native.read.bind(native);
  const input = await native.lookup(native.root, new TextEncoder().encode("input.zip"));
  t.after(() => native.forget(input.ino, 1));
  native.fileInfo = async () => ({ seekable: false });
  native.read = (ino, fh, offset, maximum, options) => {
    if (ino === input.ino) requested.push(maximum);
    return read(ino, fh, offset, maximum, options);
  };
  const shell = new Shell({ fs: native, limits: { commandLimits: { archive: { maxArchiveBytes: 1024 } } } })
    .use(archiveCommands({ limits: { chunkSize: 256 * 1024 } }));
  t.after(() => shell.dispose());
  assert.match((await shell.exec("unzip -t /input.zip")).stderr, /missing end record/);
  assert.deepEqual(requested, [256 * 1024, 256 * 1024]);
});

test("Worker archive profile preserves valid zip, unzip and tar workflows", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Buffer.from("archive payload\n"));
  const shell = new Shell({ fs: fs, limits: cloudflareWorkerLimits }).use(archiveCommands());
  t.after(() => shell.dispose());
  for (const source of ["zip -q -0 /input.zip /source", "unzip -t /input.zip", "tar -cf /input.tar /source", "tar -tf /input.tar"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.equal((await shell.exec("unzip -p /input.zip")).stdout, "archive payload\n");
  for (const source of ["zip -q -0 /other.zip /source", "tar -cf /other.tar /source"]) {
    const result = await shell.exec(source, { limits: { commandLimits: { archive: { maxEntryBytes: 1 } } } });
    assert.notEqual(result.exitCode, 0, source);
    await assert.rejects(statFusePath(fs, source.includes("other.zip") ? "/other.zip" : "/other.tar"), { code: "ENOENT" });
  }
});
