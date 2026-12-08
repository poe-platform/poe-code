import { parseZipDate } from "../../src/commands/archive/zip/dates.js";
import { zipEnvironmentArguments } from "../../src/commands/archive/zip/environment.js";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { archiveCommands } from "../../src/commands/archive/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { bindFileOutputBudget } from "../../src/contracts/filesystem-output.js";
import type { InvocationCleanup } from "../../src/contracts/index.js";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
import { archiveBytes, binary, compressed, execute, fixture, members, readOnlyArchive } from "./zip-standard-flags.helpers.js";
import { decodeZipEntry, readZipArchive } from "../../src/commands/archive/zip-format.js";
import { settings } from "../../src/commands/archive/internal.js";
import { deflateRawSync } from "node:zlib";
import { collectBytes, toByteSource } from "../../src/contracts/index.js";

test("zip uses checked pathname reads without retained-read support", async () => {
  const fs = await fixture();
  let pathnameReads = 0;
  const view = new Proxy(fs, { get(target, property) {
    if (property === "capabilitiesFor") return async (path: string) => ({ ...fs.capabilities, retainedRead: path !== "/work/binary" });
    if (property === "readStream") return (...args: Parameters<NonNullable<FileSystem["readStream"]>>) => { pathnameReads++; return fs.readStream!(...args); };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await execute("zip", view, ["bundle", "binary"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(pathnameReads, 1);
  const extracted = await execute("unzip", fs, ["-p", "bundle.zip", "binary"]);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.deepEqual(extracted.stdout, binary);
});

for (const args of [["bundle", "sub/a"], ["-0", "bundle", "sub/a"], ["-", "sub/a"]]) {
  test(`zip rejects a different opened source before reading: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    await fs.mkdir("/work/sub");
    await fs.mkdir("/private");
    await fs.writeFile("/work/sub/a", Buffer.from("safe-safe-safe\n"));
    await fs.writeFile("/private/a", Buffer.from("SECRET-SECRET!\n"));
    let reads = 0;
    let closed = 0;
    const view = new Proxy(fs, { get(target, property) {
      if (property === "openReadFile") return async (path: string, options: Parameters<NonNullable<FileSystem["openReadFile"]>>[1]) => {
        if (path !== "/work/sub/a") return fs.openReadFile!(path, options);
        await fs.rename("/work/sub", "/work/retired");
        await fs.symlink!("/private", "/work/sub");
        const handle = await fs.openReadFile!(path, options);
        await fs.rm("/work/sub");
        await fs.rename("/work/retired", "/work/sub");
        return {
          ...handle,
          async read(position: number, size: number) { reads++; return handle.read(position, size); },
          async close() { closed++; await handle.close(); },
        };
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await execute("zip", view, args);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /source changed while opening/);
    assert.equal(reads, 0);
    assert.equal(closed, 1);
    await assert.rejects(fs.stat("/work/bundle.zip"), { code: "ENOENT" });
  });
  test(`zip pins source bytes through a restored ancestry swap: ${args.join(" ")}`, async () => {
    const fs = await fixture();
    await fs.mkdir("/work/sub");
    await fs.mkdir("/private");
    const safe = Buffer.from("safe-safe-safe\n");
    await fs.writeFile("/work/sub/a", safe);
    await fs.writeFile("/private/a", Buffer.from("SECRET-SECRET!\n"));
    let swapped = false;
    let closed = 0;
    const swap = async <T>(read: () => Promise<T>): Promise<T> => {
      swapped = true;
      await fs.rename("/work/sub", "/work/retired");
      await fs.symlink!("/private", "/work/sub");
      try { return await read(); }
      finally {
        await fs.rm("/work/sub");
        await fs.rename("/work/retired", "/work/sub");
      }
    };
    const view = new Proxy(fs, { get(target, property) {
      if (property === "readStream") return async function* (path: string) {
        yield path === "/work/sub/a" ? await swap(() => fs.readFile(path)) : await fs.readFile(path);
      };
      if (property === "openReadFile") return async (path: string, options: Parameters<NonNullable<FileSystem["openReadFile"]>>[1]) => {
        const handle = await fs.openReadFile!(path, options);
        return {
          ...handle,
          read: (position: number, size: number) => path === "/work/sub/a" && !swapped
            ? swap(() => handle.read(position, size)) : handle.read(position, size),
          async close() { if (path === "/work/sub/a") closed++; await handle.close(); },
        };
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await execute("zip", view, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(swapped, true);
    const bytes = args[0] === "-" ? result.stdout : await fs.readFile("/work/bundle.zip");
    const limits = settings({});
    const signal = new AbortController().signal;
    const archive = await readZipArchive(bytes, limits, signal);
    assert.deepEqual(Buffer.from(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal })), safe);
    assert.equal(closed, 1);
  });
}

test("zip stdout archive uses binary stdout and stderr progress with descriptors", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/tiny", Buffer.from("a"));
  const result = await execute("zip", fs, ["-", "tiny"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "  adding: tiny (deflated -199%)\n");
  const archive = await readZipArchive(result.stdout, settings({}), new AbortController().signal);
  assert.equal(archive.entries[0]!.method, 8);
  assert.equal(archive.entries[0]!.flags! & 8, 8);
  await fs.writeFile("/work/stream.zip", result.stdout);
  assert.deepEqual((await execute("unzip", fs, ["-p", "stream.zip"])).stdout, Buffer.from("a"));
});

test("zip default filter creates stdout archive from binary stdin without filesystem operations", async () => {
  const fs = await fixture();
  const unavailable = new Proxy(fs, { get(target, property) {
    const value = Reflect.get(target, property);
    if (typeof value === "function") return () => { throw new Error(`unexpected filesystem operation ${String(property)}`); };
    return value;
  } });
  const result = await execute("zip", unavailable, ["-q"], {}, { stdin: toByteSource(binary) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const archive = await readZipArchive(result.stdout, settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => [entry.name, entry.size]), [["-", binary.length]]);
});

test("zip explicit stdout archive without operands has Nothing to do on stderr", async () => {
  const result = await execute("zip", await fixture(), ["-q", "-"]);
  assert.deepEqual(result, { exitCode: 12, stdout: Buffer.alloc(0), stderr: "\nzip error: Nothing to do! (-)\n" });
});

test("zip stdout ignores integrity testing and retains binary output accounting", async () => {
  const fs = await fixture();
  const registerCleanup = () => {};
  bindFileOutputBudget({ registerCleanup }, () => { throw new Error("filesystem budget used for stdout"); });
  const result = await execute("zip", fs, ["-T", "-", "binary"], {}, { registerCleanup });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.startsWith("\tzip warning: can't use -T on stdout, -T ignored\n"));
  assert.equal(result.stderr.includes("test of"), false);
  await readZipArchive(result.stdout, settings({}), new AbortController().signal);
});

for (const action of ["-u", "-f", "-d"]) {
  test(`zip stdout rejects ${action} on stderr`, async () => {
    const result = await execute("zip", await fixture(), [action, "-", "binary"]);
    assert.deepEqual(result, { exitCode: 16, stdout: Buffer.alloc(0), stderr: "\nzip error: Invalid command arguments (can't use -d, -f, -u, -U, or -g on stdout\n)\n" });
  });
}

test("zip stdout archive works through Shell binary pipelines and output limits", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs.fuse!, cwd: "/work" }).use(archiveCommands()).use(standardCommands());
  try {
    const result = await shell.exec("zip -q - binary | cat > piped.zip");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual((await execute("unzip", fs, ["-p", "piped.zip"])).stdout, binary);
  } finally { await shell.dispose(); }
  const limited = new Shell({ fs: fs.fuse!, cwd: "/work", limits: { maxOutputBytes: 1 } }).use(archiveCommands());
  try { await assert.rejects(limited.exec("zip -q - binary"), ShellLimitError); }
  finally { await limited.dispose(); }
});

test("zip stdout drains an enrolled pending output write before cancellation settles", async () => {
  const fs = await fixture();
  const controller = new AbortController();
  const consumer = new AbortController();
  const cleanups: InvocationCleanup[] = [];
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let settled = false;
  const write = async () => { entered(); await held; };
  const pending = execute("zip", fs, ["-q", "-", "binary"], {}, {
    signal: controller.signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    stdout: { write, ownedOutput: { consumerClosed: consumer.signal, write } },
  }).then(value => { settled = true; return value; }, reason => { settled = true; return reason; });
  try {
    await started;
    controller.abort(false);
    await setImmediate();
    assert.equal(settled, false);
  } finally { release(); }
  assert.equal(await pending, false);
  await Promise.all(cleanups.map(cleanup => cleanup()));
});

test("zip stdin payload preserves binary bytes and pipe metadata", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qT", "output.zip", "-"], {}, { stdin: toByteSource(binary) });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => [entry.name, entry.mode]), [["-", 0o010660]]);
  assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, binary);
  const extracted = await execute("unzip", fs, ["-o", "output.zip"]);
  assert.equal(extracted.exitCode, 0, extracted.stdout.toString() + extracted.stderr);
  assert.equal((await fs.stat("/work/-")).type, "file");
  assert.deepEqual(Buffer.from(await fs.readFile("/work/-")), binary);
});

test("zip duplicate stdin operands consume one iterator once", async () => {
  const fs = await fixture();
  let iterators = 0;
  const result = await execute("zip", fs, ["-q", "output.zip", "-", "-"], {}, {
    stdin: { async *[Symbol.asyncIterator]() { iterators++; yield compressed; } },
  });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  assert.equal(iterators, 1);
  assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, compressed);
});

test("zip stdin colliding with a literal dash filename preserves the archive", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/-", binary);
  const before = await fs.readFile("/work/sample.zip");
  const result = await execute("zip", fs, ["-q", "sample.zip", "./-", "-"], {}, { stdin: toByteSource(compressed) });
  assert.equal(result.exitCode, 16);
  assert.match(result.stdout.toString(), /cannot repeat names/u);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
});

test("zip excluded stdin payload does not acquire the input iterator", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-q", "output.zip", "-", "binary", "-x", "-"], {}, {
    stdin: { [Symbol.asyncIterator]() { throw new Error("excluded input acquired"); } },
  });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, binary);
});

test("zip stdin filename consumption leaves EOF for a later payload", async () => {
  const fs = await fixture();
  let iterators = 0;
  const result = await execute("zip", fs, ["-q@", "output.zip", "-"], {}, {
    stdin: { async *[Symbol.asyncIterator]() { iterators++; yield Buffer.from("binary\n"); } },
  });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  assert.equal(iterators, 1);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => [entry.name, entry.size]), [["binary", binary.length], ["-", 0]]);
});

test("zip oversized stdin payload preserves the existing archive", async () => {
  const fs = await fixture(await archiveBytes([{ name: "small", body: Buffer.from("a") }]));
  const before = await fs.readFile("/work/sample.zip");
  const result = await execute("zip", fs, ["-q", "sample.zip", "-"], { limits: { maxEntryBytes: 4 } }, { stdin: toByteSource(binary) });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /ZIP input byte limit exceeded/);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
});

test("zip stdin payload drains a held read before cancellation settles", async () => {
  const fs = await fixture();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const controller = new AbortController();
  let settled = false;
  let closed = false;
  const pending = execute("zip", fs, ["-q", "output.zip", "-"], {}, {
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { entered(); await held; yield binary; }
      finally { closed = true; }
    } },
  }).then(value => { settled = true; return value; }, reason => { settled = true; return reason; });
  try {
    await started;
    controller.abort(null);
    await setImmediate();
    assert.equal(settled, false);
  } finally { release(); }
  assert.equal(await pending, null);
  assert.equal(closed, true);
  await assert.rejects(fs.stat("/work/output.zip"), { code: "ENOENT" });
});

for (const { flags, method } of [
  { flags: ["-0", "-9"], method: 0 },
  { flags: ["-Z", "store", "-9"], method: 0 },
  { flags: ["--compression-method=STORE"], method: 0 },
  { flags: ["-Zdef"], method: 8 },
  { flags: ["-Z=store", "-9", "-Z", "deflate"], method: 8 },
  { flags: ["-0", "-9", "--compression-method=deflate"], method: 8 },
]) {
  test(`zip compression method ${flags.join(" ")}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-q", ...flags, "output.zip", "folder/data"]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    assert.equal(archive.entries[0]!.method, method);
    assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, compressed);
  });
}

for (const { flags, status } of [
  { flags: ["-Z", "unknown"], status: 16 },
  { flags: ["-Z"], status: 16 },
  { flags: ["-0", "-Z", "deflate"], status: 5 },
]) {
  test(`zip compression method rejects ${flags.join(" ")} without replacing the archive`, async () => {
    const fs = await fixture();
    const before = await fs.readFile("/work/sample.zip");
    const result = await execute("zip", fs, ["-q", "sample.zip", "folder/data", ...flags]);
    assert.equal(result.exitCode, status, result.stdout.toString() + result.stderr);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
  });
}

for (const flags of [
  ["--quiet", "--recurse-paths", "--junk-paths", "--test"],
  ["--qu", "--recurse-paths", "--junk-pa", "--test", "--compress-9"],
  ["--quiet", "--recurse-paths", "--junk-paths", "--include=folder/*", "--exclude=folder/"],
]) {
  test(`zip long options ${flags.join(" ")}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, [...flags, "output.zip", "folder"]);
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), ["data"]);
  });
}

for (const option of ["-ibinary", "-i=binary", "--include=binary"]) {
  test(`zip attached include ${option} before archive consumes only its attached value`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-q", option, "output.zip", "binary", "folder/data"]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), ["binary"]);
  });
}

test("zip empty attached inclusion creates an empty archive", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["--quiet", "--include=", "output.zip", "binary"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.length, 0);
});

test("zip long suffix and stdin options preserve literal long-looking filenames after --", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/--test", compressed);
  const result = await execute("zip", fs, ["--quiet", "--names-stdin", "--suffixes=data", "output.zip", "--", "--test"], {}, {
    stdin: toByteSource("folder/data\n"),
  });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => [entry.name, entry.method]), [["folder/data", 0], ["--test", 8]]);
});

for (const action of ["--update", "--freshen", "--delete"]) {
  test(`zip long action ${action} uses the existing archive`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["--quiet", action, "sample.zip", "binary"]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
    assert.equal(archive.entries.some(entry => entry.name === "binary"), action !== "--delete");
  });
}

for (const option of ["--rec", "--quiet=yes", "--no-wild=yes", "--unknown"]) {
  test(`zip rejects ${option} without publication`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, [option, "output.zip", "binary"]);
    assert.equal(result.exitCode, 16);
    await assert.rejects(fs.stat("/work/output.zip"), { code: "ENOENT" });
  });
}

for (const { name, flags, method } of [
  { name: "payload.zip", flags: [], method: 0 },
  { name: "payload.ZIP", flags: [], method: 8 },
  { name: "payload.zip", flags: ["-9"], method: 8 },
  { name: "payload.txt", flags: ["-n", ".txt"], method: 0 },
  { name: "payload.txt", flags: ["-n=.txt"], method: 0 },
  { name: "payload.txt", flags: ["-n", ".TXT"], method: 8 },
  { name: "payload.txt", flags: ["-9", "-n.txt"], method: 8 },
  { name: "payload.zip", flags: ["-n", ":"], method: 8 },
  { name: "payload.zip", flags: ["-n", ""], method: 0 },
]) {
  test(`zip suffix storage ${name} ${flags.join(" ")}`, async () => {
    const fs = await fixture();
    await fs.writeFile(`/work/${name}`, compressed);
    const result = await execute("zip", fs, ["-q", ...flags, "output.zip", name]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    assert.equal(archive.entries[0]!.method, method);
    assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, compressed);
  });
}

for (const flag of ["-u", "-f"]) {
  test(`zip ${flag} updates newer members but skips equal whole-second timestamps`, async () => {
    const fs = await fixture();
    const before = await fs.readFile("/work/sample.zip");
    const old = Date.parse("2024-01-02T03:04:06Z");
    await fs.writeFile("/work/binary", Buffer.from("new"));
    await fs.utimes!("/work/binary", old + 500, old + 500);
    const same = await execute("zip", fs, [flag, "sample.zip", "binary"]);
    assert.deepEqual(same, { exitCode: 12, stdout: Buffer.alloc(0), stderr: "" });
    assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
    await fs.utimes!("/work/binary", old + 1000, old + 1000);
    const newer = await execute("zip", fs, [flag, "sample.zip", "binary"]);
    assert.equal(newer.exitCode, 0, newer.stdout.toString() + newer.stderr);
    assert.ok(newer.stdout.toString().startsWith(flag === "-f" ? "freshening: binary" : "updating: binary"));
    assert.deepEqual((await execute("unzip", fs, ["-p", "sample.zip", "binary"])).stdout, Buffer.from("new"));
  });

  test(`zip ${flag} with no operands selects existing archive paths`, async () => {
    const fs = await fixture();
    await fs.writeFile("/work/binary", Buffer.from("new"));
    const result = await execute("zip", fs, ["-q", flag, "sample.zip", "-i", "binary"]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    assert.deepEqual((await execute("unzip", fs, ["-p", "sample.zip", "binary"])).stdout, Buffer.from("new"));
  });
}

test("zip freshen excludes new members while update adds them", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/new", binary);
  const before = await fs.readFile("/work/sample.zip");
  const freshen = await execute("zip", fs, ["-qf", "sample.zip", "new"]);
  assert.deepEqual(freshen, { exitCode: 12, stdout: Buffer.alloc(0), stderr: "" });
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
  const update = await execute("zip", fs, ["-qu", "sample.zip", "new"]);
  assert.equal(update.exitCode, 0, update.stdout.toString() + update.stderr);
  assert.deepEqual((await execute("unzip", fs, ["-p", "sample.zip", "new"])).stdout, binary);
});

test("zip update skips unchanged payload reads and freshen does not create missing archives", async () => {
  const fs = await fixture();
  const old = Date.parse("2024-01-02T03:04:06Z");
  await fs.utimes!("/work/binary", old, old);
  const view = new Proxy(fs, { get(target, property) {
    const value: unknown = Reflect.get(target, property);
    if (property === "readStream" || property === "readFile" || property === "openReadFile") return (path: string, ...args: unknown[]) => {
      assert.notEqual(path, "/work/binary", "unchanged source payload read");
      return Reflect.apply(value as (...args: unknown[]) => unknown, target, [path, ...args]);
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.deepEqual(await execute("zip", view, ["-u", "sample.zip", "binary"]), { exitCode: 12, stdout: Buffer.alloc(0), stderr: "" });
  const missing = await execute("zip", view, ["-f", "missing.zip", "binary"]);
  assert.deepEqual(missing, { exitCode: 12, stdout: Buffer.from("\tzip warning: missing.zip not found or empty\n"), stderr: "" });
  await assert.rejects(fs.stat("/work/missing.zip"), { code: "ENOENT" });
});

for (const flags of [["-uf"], ["-d", "-u"], ["-df"]]) {
  test(`zip ${flags} rejects conflicting actions`, async () => {
    const result = await execute("zip", await fixture(), [...flags, "sample.zip", "binary"]);
    assert.equal(result.exitCode, 16);
    assert.match(result.stdout.toString(), /specify just one action/u);
  });
}

test("zip -d matches archive members without reading their source files", async () => {
  const fs = await fixture();
  await fs.rm("/work/folder", { recursive: true });
  const before = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  const result = await execute("zip", fs, ["-d", "sample.zip", "folder/*"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from("deleting: folder/\ndeleting: folder/data\n"), stderr: "" });
  const after = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(after.entries, before.entries.filter(entry => !entry.name.startsWith("folder/")));
  assert.deepEqual(after.comment, before.comment);
});

test("zip -d combines archive-pattern operands with inclusion and exclusion", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qd", "sample.zip", "*", "-i", "folder/*", "binary", "-x", "folder/"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
  const after = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(after.entries.map(entry => entry.name), ["folder/", "empty", "link"]);
});

test("zip -d reports unmatched operands and preserves the old bytes", async () => {
  const fs = await fixture();
  const before = await fs.readFile("/work/sample.zip");
  const result = await execute("zip", fs, ["-d", "sample.zip", "none"]);
  assert.deepEqual(result, { exitCode: 12, stdout: Buffer.from("\tzip warning: name not matched: none\n\nzip error: Nothing to do! (sample.zip)\n"), stderr: "" });
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
});

test("zip -d deletes all entries to an empty ZIP and -T preserves the original instead", async () => {
  const fs = await fixture();
  const before = await fs.readFile("/work/sample.zip");
  const tested = await execute("zip", fs, ["-qdT", "sample.zip", "*"]);
  assert.equal(tested.exitCode, 8);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
  const result = await execute("zip", fs, ["-qd", "sample.zip", "*"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const after = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.equal(after.entries.length, 0);
});

test("zip -d warns about ignored recursion and missing archives", async () => {
  const fs = await fixture();
  const recursive = await execute("zip", fs, ["-rd", "sample.zip", "binary"]);
  assert.equal(recursive.exitCode, 0, recursive.stdout.toString() + recursive.stderr);
  assert.ok(recursive.stdout.toString().startsWith("\tzip warning: invalid option(s) used with -d; ignored.\n"));
  const missing = await execute("zip", fs, ["-d", "missing.zip", "binary"]);
  assert.deepEqual(missing, { exitCode: 12, stdout: Buffer.from("\tzip warning: missing.zip not found or empty\n\tzip warning: name not matched: binary\n\nzip error: Nothing to do! (missing.zip)\n"), stderr: "" });
  await assert.rejects(fs.stat("/work/missing.zip"), { code: "ENOENT" });
});

test("zip -T validates created binary data and reports success after progress", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-T", "output.zip", "binary", "folder/data"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  assert.ok(result.stdout.toString().endsWith("test of output.zip OK\n"));
  assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, Buffer.concat([binary, compressed]));
  const quiet = await execute("zip", fs, ["-qT", "quiet.zip", "binary"]);
  assert.deepEqual(quiet, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
});

for (const corruption of ["CRC", "invalid deflate", "trailing deflate"] as const) {
  test(`zip -T detects retained ${corruption} before publishing updates`, async () => {
    const bytes = await archiveBytes([{ name: "stale", body: compressed }], entries => {
      const entry = entries[0]!;
      if (corruption === "CRC") entries[0] = { ...entry, crc32: 0 };
      else entries[0] = { ...entry, data: corruption === "invalid deflate" ? Uint8Array.of(7) : Buffer.concat([entry.data, Uint8Array.of(0)]) };
    });
    const fs = await fixture(bytes);
    const result = await execute("zip", fs, ["-qT", "sample.zip", "binary"]);
    assert.equal(result.exitCode, 8);
    assert.match(result.stdout.toString(), /Zip file invalid/u);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), bytes);
  });
}

test("zip -T refuses an empty result without publishing it", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qT", "output.zip", "binary", "-i", "none"]);
  assert.equal(result.exitCode, 8);
  await assert.rejects(fs.stat("/work/output.zip"), { code: "ENOENT" });
});

test("zip -qT tests escaping link payloads without extraction or stdout charging", async () => {
  const fs = await fixture();
  await fs.symlink!("/outside", "/work/link");
  const registerCleanup = () => {};
  let charged = 0;
  bindFileOutputBudget({ registerCleanup }, sink => ({ async write(bytes) {
    charged += bytes.length;
    await sink.write(bytes);
  } }));
  const result = await execute("zip", fs, ["-qyT", "output.zip", "link"], { limits: { maxTextBytes: 1 } }, { registerCleanup });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
  assert.equal(charged, (await fs.stat("/work/output.zip")).size);
});

test("zip -y stores live and broken links as target bytes and Unix symlink modes", async () => {
  const fs = await fixture();
  await fs.symlink!("binary", "/work/link");
  await fs.symlink!("missing", "/work/broken");
  const result = await execute("zip", fs, ["-qy", "output.zip", "link", "broken"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => ({ name: entry.name, symlink: entry.symlink, method: entry.method, data: Buffer.from(entry.data) })), [
    { name: "link", symlink: true, method: 0, data: Buffer.from("binary") },
    { name: "broken", symlink: true, method: 0, data: Buffer.from("missing") },
  ]);
  assert.equal(archive.entries[0]!.mode, (await fs.lstat("/work/link")).mode);
});

test("zip -ryj stores directory-cycle and escaping links without traversing targets", async () => {
  const fs = await fixture();
  await fs.symlink!(".", "/work/folder/cycle");
  await fs.symlink!("/outside", "/work/folder/outside");
  const result = await execute("zip", fs, ["-qryj", "output.zip", "folder"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["cycle", "data", "outside"]);
  assert.equal(archive.entries.find(entry => entry.name === "cycle")!.symlink, true);
  assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip", "outside"])).stdout, Buffer.from("/outside"));
});

test("zip -y detects replacement of a symlink while reading and preserves the archive", async () => {
  const fs = await fixture();
  await fs.symlink!("binary", "/work/link");
  const before = await fs.readFile("/work/sample.zip");
  const readlink = fs.readlink!.bind(fs);
  let changed = false;
  Object.defineProperty(fs, "readlink", { value: async (path: string) => {
    const target = await readlink(path);
    if (!changed && path === "/work/link") {
      changed = true;
      await fs.rm(path);
      await fs.symlink!("folder", path);
    }
    return target;
  } });
  const result = await execute("zip", fs, ["-qy", "sample.zip", "link"]);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /source changed while reading/u);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
});

test("zip -rD omits directory entries while traversing unmatched parents", async () => {
  const fs = await fixture();
  await fs.mkdir("/work/folder/empty");
  const result = await execute("zip", fs, ["-qrD", "output.zip", "folder", "-i", "folder/data"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["folder/data"]);
});

test("zip -D leaves existing directory members intact", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qrD", "sample.zip", "folder"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.some(entry => entry.name === "folder/"), true);
});

test("zip -D with only a directory and no recursion returns Nothing to do", async () => {
  const result = await execute("zip", await fixture(), ["-qD", "output.zip", "folder"]);
  assert.equal(result.exitCode, 12);
  assert.match(result.stdout.toString(), /Nothing to do/u);
});

test("zip -@ reads stdin names before operands and preserves whitespace", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/ spaced ", binary);
  await fs.writeFile("/work/tab\t", binary);
  await fs.writeFile("/work/-q", binary);
  const result = await execute("zip", fs, ["-q", "output.zip", "binary", "-@", "folder/data"], {}, {
    stdin: toByteSource(" spaced \r\n\ntab\t\n-q\r\r\n"),
  });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), [" spaced ", "tab\t", "-q", "binary", "folder/data"]);
});

test("zip -@ supports fragmented UTF-8, a final unterminated line and repeated flags", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/tigér", binary);
  const bytes = Buffer.from("tigér\nfolder/data");
  let pulls = 0;
  const result = await execute("zip", fs, ["-q@@", "output.zip"], {}, {
    stdin: { async *[Symbol.asyncIterator]() { for (const byte of bytes) { pulls++; yield Uint8Array.of(byte); } } },
  });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  assert.equal(pulls, bytes.length);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["tigér", "folder/data"]);
});

for (const { input, limits, diagnostic } of [
  { input: Buffer.from("binary\n"), limits: { maxFilesFromBytes: 2 }, diagnostic: "maxBytes" },
  { input: Buffer.from("binary\nfolder/data\n"), limits: { maxMembers: 1 }, diagnostic: "operand limit" },
  { input: Buffer.from("12345678901234567890\n"), limits: { maxPathBytes: 16 }, diagnostic: "path byte limit" },
  { input: Uint8Array.of(255, 10), limits: {}, diagnostic: "invalid UTF-8" },
  { input: Uint8Array.of(98, 0, 10), limits: {}, diagnostic: "NUL" },
]) {
  test(`zip -@ rejects ${diagnostic} before publication`, async () => {
    const fs = await fixture();
    const before = await fs.readFile("/work/sample.zip");
    const result = await execute("zip", fs, ["-q@", "sample.zip"], { limits }, { stdin: toByteSource(input) });
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
  });
}

test("zip -@ with no names returns Nothing to do", async () => {
  const result = await execute("zip", await fixture(), ["-q@", "output.zip"], {}, { stdin: toByteSource("\n\r\n") });
  assert.equal(result.exitCode, 12);
  assert.match(result.stdout.toString(), /Nothing to do/u);
});

test("zip -@ drains an admitted stdin read before cancellation settles", async () => {
  const fs = await fixture();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const controller = new AbortController();
  let closed = false;
  let settled = false;
  const pending = execute("zip", fs, ["-q@", "output.zip"], {}, {
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { entered(); await held; yield Buffer.from("binary\n"); }
      finally { closed = true; }
    } },
  }).then(value => { settled = true; return value; }, reason => { settled = true; return reason; });
  try {
    await started;
    controller.abort(false);
    await setImmediate();
    assert.equal(settled, false);
  } finally { release(); }
  assert.equal(await pending, false);
  assert.equal(closed, true);
  await assert.rejects(fs.stat("/work/output.zip"), { code: "ENOENT" });
});

for (let level = 0; level <= 9; level++) {
  test(`zip -q${level} applies the requested compression level`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, [`-q${level}`, "output.zip", "folder/data"]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    const entry = archive.entries[0]!;
    assert.equal(entry.method, level === 0 ? 0 : 8);
    assert.deepEqual(Buffer.from(entry.data), level === 0 ? compressed : deflateRawSync(compressed, { level }));
    assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, compressed);
  });
}

test("zip uses the last compression level even after operands", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-9", "output.zip", "folder/data", "-0"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries[0]!.method, 0);
});

for (const { args, names } of [
  { args: ["-qr", "output.zip", "folder", "binary", "-x", "folder/*"], names: ["binary"] },
  { args: ["-qr", "output.zip", "folder", "binary", "-i", "folder/d?t[ab]"], names: ["folder/data"] },
  { args: ["-qrj", "output.zip", "folder", "binary", "-i", "folder/*", "-x", "folder/"], names: ["data", "binary"] },
  { args: ["-qr", "-x", "folder/*", "@", "output.zip", "folder", "binary"], names: ["binary"] },
  { args: ["-qr", "output.zip", "folder", "binary", "-ifolder/*", "-x", "folder/"], names: ["folder/data"] },
]) {
  test(`zip filters ${args.join(" ")} against source member paths`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, args);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), names);
  });
}

for (const flag of ["-x", "-i"]) {
  test(`zip ${flag} requires a pattern`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["output.zip", "binary", flag]);
    assert.equal(result.exitCode, 16);
    assert.match(result.stdout.toString(), /requires a value/u);
    await assert.rejects(fs.stat("/work/output.zip"), { code: "ENOENT" });
  });
}

test("zip unmatched inclusion publishes an empty archive while exclusion-only returns Nothing to do", async () => {
  const fs = await fixture();
  const included = await execute("zip", fs, ["output.zip", "binary", "-i", "none"]);
  assert.deepEqual(included, { exitCode: 0, stdout: Buffer.from("\tzip warning: zip file empty\n"), stderr: "" });
  const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.length, 0);
  const excluded = await execute("zip", fs, ["excluded.zip", "binary", "-x", "*"]);
  assert.equal(excluded.exitCode, 12);
  await assert.rejects(fs.stat("/work/excluded.zip"), { code: "ENOENT" });
});

test("zip filters preserve unselected existing members and avoid reading excluded payloads", async () => {
  const fs = await fixture();
  const original = await fs.readFile("/work/sample.zip");
  await fs.writeFile("/work/binary", Buffer.from("replacement"));
  const view = new Proxy(fs, { get(target, property) {
    const value: unknown = Reflect.get(target, property);
    if (typeof value !== "function") return value;
    if (["readFile", "readStream", "openReadFile"].includes(String(property))) return (path: string, ...args: unknown[]) => {
      assert.notEqual(path, "/work/folder/data", "excluded payload read");
      return Reflect.apply(value, target, [path, ...args]);
    };
    return value.bind(target);
  } });
  const result = await execute("zip", view, ["-qr", "sample.zip", "folder", "binary", "-x", "folder/*"]);
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
  const before = await readZipArchive(original, settings({}), new AbortController().signal);
  const after = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(after.entries.find(entry => entry.name === "folder/data"), before.entries.find(entry => entry.name === "folder/data"));
  assert.deepEqual((await execute("unzip", fs, ["-p", "sample.zip", "binary"])).stdout, Buffer.from("replacement"));
});

for (const { flags, source } of [
  { flags: ["-j"], source: "/work/folder/data" },
  { flags: ["-qj"], source: "folder/data" },
  { flags: ["-jr"], source: "folder" },
  { flags: ["-r", "-j"], source: "folder" },
]) {
  test(`zip ${flags.join(" ")} stores basenames and omits directory entries`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, [...flags, "output.zip", "binary", source]);
    assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/output.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), ["binary", "data"]);
    assert.deepEqual((await execute("unzip", fs, ["-p", "output.zip"])).stdout, Buffer.concat([binary, compressed]));
  });
}

test("zip -j rejects basename collisions without replacing an existing archive", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/folder/binary", compressed);
  const before = await fs.readFile("/work/sample.zip");
  const result = await execute("zip", fs, ["-j", "sample.zip", "binary", "folder/binary"]);
  assert.equal(result.exitCode, 16);
  assert.match(result.stdout.toString(), /cannot repeat names in zip file/u);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
});

test("zip -j supports the reported image command through Shell", async () => {
  const fs = await fixture();
  await fs.mkdir("/tmp");
  await fs.writeFile("/tmp/basketball-tiger.png", binary);
  await fs.writeFile("/tmp/basketball-tiger-back.png", compressed);
  const shell = new Shell({ fs: fs.fuse! }).use(archiveCommands()).use(standardCommands());
  try {
    const result = await shell.exec("cd /tmp && zip -j basketball-tiger-images.zip basketball-tiger.png basketball-tiger-back.png && unzip -p basketball-tiger-images.zip > images");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await fs.readFile("/tmp/images")), Buffer.concat([binary, compressed]));
  } finally { await shell.dispose(); }
});

for (const flags of [["-q"], ["-qq"], ["-qr"], ["-rq"], ["-r", "-q"]]) {
  test(`zip ${flags.join(" ")} suppresses create/update progress without a text budget charge`, async () => {
    const fs = await fixture();
    for (let update = 0; update < 2; update++) {
      const result = await execute("zip", fs, [...flags, "output", "binary", "folder/data"], { limits: { maxTextBytes: 1 } });
      assert.deepEqual(result, { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
      const output = await execute("unzip", fs, ["-p", "output.zip"]);
      assert.equal(output.exitCode, 0, output.stderr);
      assert.deepEqual(output.stdout, Buffer.concat([binary, compressed]));
    }
  });
}

test("zip -q retains fatal diagnostics and native statuses, suppressing advisory missing-source warnings", async () => {
  const fs = await fixture();
  assert.deepEqual(await execute("zip", fs, ["-q", "output", "missing"]), {
    exitCode: 12, stdout: Buffer.from("\nzip error: Nothing to do! (output.zip)\n"), stderr: "",
  });
  assert.deepEqual(await execute("zip", fs, ["-q", "output", "missing", "binary"]), { exitCode: 0, stdout: Buffer.alloc(0), stderr: "" });
  const invalid = await execute("zip", fs, ["-q", "-!", "output", "binary"]);
  assert.equal(invalid.exitCode, 16);
  assert.match(invalid.stdout.toString(), /zip error: Invalid command arguments/u);
  const limited = await execute("zip", fs, ["-q", "output", "binary"], { limits: { maxEntryBytes: 1 } });
  assert.equal(limited.exitCode, 2);
  assert.notEqual(limited.stderr, "");
});

for (const flags of [["-p"], ["-pp"], ["-lp"], ["-pl"], ["-l", "-p"], ["-p", "-l"], ["-op"], ["-po"]]) {
  test(`unzip ${flags.join(" ")} streams raw members in archive order without any extraction access`, async () => {
    const observed = readOnlyArchive(await fixture());
    let stdinRead = false;
    const result = await execute("unzip", observed.fs, [...flags, "sample.zip"], { limits: { maxTextBytes: 16 } }, {
      stdin: { [Symbol.asyncIterator]() { stdinRead = true; throw new Error("must not read stdin"); } },
      registerCleanup() {},
    });
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat(members.map(member => member.body)), stderr: "" });
    assert.equal(stdinRead, false);
    assert.ok(observed.calls.length > 0);
    assert.ok(observed.calls.every(call => call.path === "/work/sample.zip" || call.method === "capabilitiesFor" && call.path === "/work"), JSON.stringify(observed.calls));
  });
}

test("unzip -p ignores -d with a diagnostic even when combined with -l and -o", async () => {
  const observed = readOnlyArchive(await fixture());
  assert.deepEqual(await execute("unzip", observed.fs, ["-plod/absent/path", "sample.zip", "binary"]), {
    exitCode: 0, stdout: binary, stderr: "caution:  not extracting; -d ignored\n",
  });
  assert.ok(observed.calls.every(call => call.path === "/work/sample.zip" || call.method === "capabilitiesFor" && call.path === "/work"));
});

for (const selection of [
  { args: ["folder/*", "binary"], body: Buffer.concat([binary, compressed]), status: 0, error: "" },
  { args: ["binary", "binary"], body: binary, status: 11, error: "caution: filename not matched:  binary\n" },
  { args: ["b?n[aeiou]ry"], body: binary, status: 0, error: "" },
  { args: ["empty"], body: Buffer.alloc(0), status: 0, error: "" },
  { args: ["folder/"], body: Buffer.alloc(0), status: 0, error: "" },
  { args: ["missing"], body: Buffer.alloc(0), status: 11, error: "caution: filename not matched:  missing\n" },
  { args: ["binary", "missing"], body: binary, status: 11, error: "caution: filename not matched:  missing\n" },
]) {
  test(`unzip -p selection ${selection.args.join(" ")}`, async () => {
    const observed = readOnlyArchive(await fixture());
    assert.deepEqual(await execute("unzip", observed.fs, ["-p", "sample", ...selection.args]), {
      exitCode: selection.status, stdout: selection.body, stderr: selection.error,
    });
  });
}

test("unzip -p reports missing and empty archives without stdout", async () => {
  const missing = await execute("unzip", await fixture(), ["-p", "missing.zip"]);
  assert.equal(missing.exitCode, 9);
  assert.equal(missing.stdout.length, 0);
  assert.equal(missing.stderr, "");
  const empty = await execute("unzip", await fixture(await archiveBytes([])), ["-p", "sample.zip"]);
  assert.deepEqual(empty, { exitCode: 1, stdout: Buffer.alloc(0), stderr: "warning [sample.zip]:  zipfile is empty\n" });
});

test("unzip -p streams symlink targets as bytes without extraction-target restrictions", async () => {
  const input = [{ name: "link", body: Buffer.from("/outside"), symlink: true }, { name: "binary-link", body: binary, symlink: true }];
  const observed = readOnlyArchive(await fixture(await archiveBytes(input)));
  const result = await execute("unzip", observed.fs, ["-p", "sample.zip"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.concat(input.map(member => member.body)), stderr: "" });
});

test("unzip -p reports CRC failure after delivered bytes and never stages files", async () => {
  const bytes = await archiveBytes([members[1]!], entries => { entries[0] = { ...entries[0]!, crc32: 0 }; });
  const observed = readOnlyArchive(await fixture(bytes));
  const result = await execute("unzip", observed.fs, ["-p", "sample.zip"]);
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.stdout, binary);
  assert.match(result.stderr, /CRC32 mismatch/u);
});

for (const limits of [{ maxEntryBytes: 1 }, { maxTotalBytes: binary.length }, { maxArchiveBytes: 1 }, { maxMembers: 1 }, { maxPatternSteps: 1 }]) {
  test(`unzip -p retains archive limits ${JSON.stringify(limits)}`, async () => {
    const observed = readOnlyArchive(await fixture());
    const result = await execute("unzip", observed.fs, ["-p", "sample.zip"], { limits });
    assert.equal(result.exitCode, 2);
    assert.notEqual(result.stderr, "");
  });
}

test("unzip -p uses stdout accounting, never filesystem output accounting", async () => {
  const registerCleanup = () => {};
  bindFileOutputBudget({ registerCleanup }, () => { throw new Error("filesystem output charged"); });
  const result = await execute("unzip", readOnlyArchive(await fixture()).fs, ["-p", "sample.zip", "binary"], {}, { registerCleanup });
  assert.deepEqual(result, { exitCode: 0, stdout: binary, stderr: "" });
});

test("unzip -p respects Shell stdout limits and binary pipelines", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs.fuse!, cwd: "/work", limits: { maxOutputBytes: binary.length * 3 } }).use(archiveCommands()).use(standardCommands());
  try {
    const exact = await shell.exec("unzip -p sample.zip binary | cat > copied");
    assert.equal(exact.exitCode, 0, exact.stderr);
    assert.deepEqual(Buffer.from(await fs.readFile("/work/copied")), binary);
    await assert.rejects(shell.exec("unzip -p sample.zip folder/data"), ShellLimitError);
  } finally { await shell.dispose(); }
});

for (const reason of [false, 0, "", null]) {
  test(`unzip -p preserves cancellation ${JSON.stringify(reason)} at stdout`, async () => {
    const controller = new AbortController();
    let writes = 0;
    await assert.rejects(execute("unzip", readOnlyArchive(await fixture()).fs, ["-p", "sample.zip", "folder/data"], { limits: { chunkSize: 512 } }, {
      signal: controller.signal,
      stdout: { async write() { writes++; controller.abort(reason); } },
    }), error => Object.is(error, reason));
    assert.equal(writes, 1);
  });
}

for (const corruption of ["invalid deflate", "truncated deflate", "trailing deflate", "length", "entry limit", "aggregate limit"] as const) {
  test(`unzip -p enforces ${corruption} on actual decompression without publication`, async () => {
    const first = { name: "first", body: Buffer.alloc(512, 65) };
    const second = { name: "second", body: Buffer.alloc(512, 66) };
    const bytes = await archiveBytes(corruption === "aggregate limit" ? [first, second] : [second], entries => {
      const index = entries.length - 1;
      const entry = entries[index]!;
      assert.equal(entry.method, 8);
      if (corruption === "invalid deflate") entries[index] = { ...entry, data: Uint8Array.of(7) };
      else if (corruption === "truncated deflate") entries[index] = { ...entry, data: entry.data.subarray(0, entry.data.length - 1) };
      else if (corruption === "trailing deflate") entries[index] = { ...entry, data: Buffer.concat([entry.data, Uint8Array.of(0)]) };
      else entries[index] = { ...entry, size: 1 };
    });
    const result = await execute("unzip", readOnlyArchive(await fixture(bytes)).fs, ["-p", "sample.zip"], {
      limits: { chunkSize: 512, ...(corruption === "entry limit" ? { maxEntryBytes: 256 } : {}), ...(corruption === "aggregate limit" ? { maxTotalBytes: 700 } : {}) },
    });
    assert.equal(result.exitCode, 2);
    assert.notEqual(result.stderr, "");
    if (corruption === "aggregate limit") {
      assert.deepEqual(result.stdout, first.body);
      assert.match(result.stderr, /actual decompressed byte limit exceeded/u);
    }
    if (corruption === "entry limit") assert.equal(result.stdout.length, 0);
    if (corruption === "length") assert.match(result.stderr, /uncompressed size mismatch/u);
    if (corruption === "trailing deflate") assert.match(result.stderr, /trailing compressed data/u);
  });
}

test("unzip -p does not decode unselected CRC-corrupt members", async () => {
  const bytes = await archiveBytes([members[1]!, members[2]!], entries => { entries[1] = { ...entries[1]!, crc32: 0 }; });
  const result = await execute("unzip", readOnlyArchive(await fixture(bytes)).fs, ["-p", "sample.zip", "binary"]);
  assert.deepEqual(result, { exitCode: 0, stdout: binary, stderr: "" });
});

test("unzip -p still bounds comments even though they are not printed", async () => {
  const result = await execute("unzip", readOnlyArchive(await fixture()).fs, ["-p", "sample.zip"], { limits: { maxTextBytes: 1 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /comment limit/u);
});

for (const streaming of [false, true]) {
  test(`unzip -p drains cancelled ${streaming ? "spooled stream" : "retained"} reads without extracting`, async () => {
    const fs = await fixture();
    const bytes = await fs.readFile("/work/sample.zip");
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    let closed = false;
    const readOnly = streaming ? fs : readOnlyArchive(fs).fs;
    const overrides: Partial<FileSystem> = {
      capabilities: { ...readOnly.capabilities, retainedRead: true, streamingRead: streaming },
      capabilitiesFor: async path => ({ ...readOnly.capabilities, retainedRead: path !== "/work/sample.zip" || !streaming, streamingRead: true }),
      async openReadFile(path, options) { if (path !== "/work/sample.zip") return fs.openReadFile!(path, options); return {
        async stat() { return fs.stat("/work/sample.zip"); },
        async read(position, maximum) { entered(); await held; return bytes.subarray(position, position + maximum); },
        async close() { closed = true; },
      }; },
      readStream() { return { async *[Symbol.asyncIterator]() { try { entered(); await held; yield bytes; } finally { closed = true; } } }; },
    };
    const delayed = new Proxy(readOnly, { get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const controller = new AbortController();
    let settled = false;
    const pending = execute("unzip", delayed, ["-p", "sample.zip"], {}, { signal: controller.signal }).then(
      value => { settled = true; return value; }, error => { settled = true; return error; },
    );
    try {
      await Promise.race([started, pending.then(result => { assert.fail(`read never started: ${JSON.stringify(result)}`); })]);
      controller.abort(false);
      await setImmediate();
      assert.equal(settled, false);
    } finally { release(); }
    assert.equal(await pending, false);
    assert.equal(closed, true);
  });
}

test("unzip -p awaits stdout backpressure and stops on a sink failure", async () => {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let writes = 0;
  let settled = false;
  const failure = new Error("sink refused");
  const errors: unknown[] = [];
  const pending = execute("unzip", readOnlyArchive(await fixture()).fs, ["-p", "sample.zip", "folder/data"], { limits: { chunkSize: 512 } }, {
    stdout: { async write() { writes++; entered(); await held; throw failure; } },
    onInternalError(error) { errors.push(error); },
  }).then(result => { settled = true; return result; });
  try {
    await started;
    await setImmediate();
    assert.equal(writes, 1);
    assert.equal(settled, false);
  } finally { release(); }
  const result = await pending;
  assert.equal(result.exitCode, 2);
  assert.equal(writes, 1);
  assert.deepEqual(errors, [failure]);
});

test("unzip -p drains an enrolled stdout write before cancellation settles", async () => {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const controller = new AbortController();
  const consumer = new AbortController();
  const cleanups: InvocationCleanup[] = [];
  let writes = 0;
  const write = async () => { writes++; entered(); await held; };
  let settled = false;
  const pending = execute("unzip", readOnlyArchive(await fixture()).fs, ["-p", "sample.zip", "folder/data"], { limits: { chunkSize: 512 } }, {
    signal: controller.signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    stdout: { write, ownedOutput: { consumerClosed: consumer.signal, write } },
  }).then(value => { settled = true; return value; }, error => { settled = true; return error; });
  try {
    await started;
    controller.abort(false);
    await setImmediate();
    assert.equal(settled, false, "owned output still writing");
  } finally { release(); }
  assert.equal(await pending, false);
  await Promise.all(cleanups.map(cleanup => cleanup()));
  assert.equal(writes, 1);
});

test("zip -q still charges file output and preserves an existing archive when the budget rejects publication", async () => {
  const fs = await fixture();
  const before = await fs.readFile("/work/sample.zip");
  const shell = new Shell({ fs: fs.fuse!, cwd: "/work", limits: { maxOutputBytes: 1 } }).use(archiveCommands());
  try {
    await assert.rejects(shell.exec("zip -q sample.zip binary"), ShellLimitError);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), before);
    assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["binary", "folder", "sample.zip"]);
  } finally { await shell.dispose(); }
});

for (const option of ["-fz", "--force-zip64", "--force-zip64-"]) {
  test(`zip supports ZIP64 switch ${option}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-q", option, "forced.zip", "binary"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = Buffer.from(await fs.readFile("/work/forced.zip"));
    assert.equal(bytes.readUInt16LE(4), option.endsWith("-") ? 10 : 45);
    assert.deepEqual((await execute("unzip", fs, ["-p", "forced.zip"])).stdout, binary);
  });
}
test("zip stdin uses ZIP64 by default and disabling restores classic records", async () => {
  for (const options of [[], ["-fz-"], ["-fz", "-fz-"], ["-fz-", "-fz"]]) {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-q", ...options, "stdin.zip", "-"], {}, { stdin: toByteSource(binary) });
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = Buffer.from(await fs.readFile("/work/stdin.zip"));
    // Spooling a named output makes the size and CRC known before publication.
    assert.equal(bytes.readUInt16LE(4), options.at(-1) === "-fz-" ? 10 : 45);
    assert.equal(bytes.readUInt16LE(6) & 8, 0);
    assert.deepEqual((await execute("unzip", fs, ["-p", "stdin.zip"])).stdout, binary);
  }
});

test("zip stdout streams bounded chunks and waits for sink backpressure", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/large", Uint8Array.from({ length: 4096 }, (_, index) => index % 251));
  const chunks: Uint8Array[] = [];
  let release!: () => void;
  let admitted!: () => void;
  const first = new Promise<void>(resolve => { admitted = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const pending = execute("zip", fs, ["-q0", "-", "large"], { limits: { chunkSize: 512 } }, { stdout: { async write(chunk) {
    chunks.push(new Uint8Array(chunk));
    assert.ok(chunk.length <= 512);
    if (chunks.length === 1) { admitted(); await held; }
  } } });
  await first;
  await setImmediate();
  assert.equal(chunks.length, 1);
  release();
  const result = await pending;
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(chunks.length > 8);
  const archive = await readZipArchive(Buffer.concat(chunks), settings({}), new AbortController().signal);
  assert.equal(archive.entries[0]!.size, 4096);
});
test("zip stdout sink rejection stops subsequent stream writes", async () => {
  const fs = await fixture();
  let writes = 0;
  const result = await execute("zip", fs, ["-q0", "-", "binary"], {}, { stdout: { async write() {
    writes++;
    throw new Error("closed sink");
  } } });
  assert.equal(result.exitCode, 2);
  assert.equal(writes, 1);
  assert.equal(result.stderr, "zip: internal error\n");
});

for (const options of [["-X"], ["--strip-extra"], ["-X-"], ["--strip-extra-"], ["-X", "-X-"], ["-X-", "-X"]]) {
  test(`zip metadata switch ${options.join(" ")} rewrites only selected members`, async () => {
    const opaque = Buffer.from([0xfe, 0xca, 2, 0, 104, 105]);
    const initial = await archiveBytes(members, entries => {
      for (const entry of entries) { entry.localExtra = opaque; entry.centralExtra = opaque; }
    });
    const fs = await fixture(initial);
    const result = await execute("zip", fs, ["-q", ...options, "sample.zip", "binary"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
    const rewritten = archive.entries.find(entry => entry.name === "binary")!;
    const untouched = archive.entries.find(entry => entry.name === "folder/data")!;
    const retain = options.at(-1)!.endsWith("-");
    assert.equal(Buffer.from(rewritten.localExtra!).includes(opaque), retain);
    assert.equal(Buffer.from(rewritten.centralExtra!).includes(opaque), retain);
    if (!retain) { assert.equal(rewritten.localExtra!.length, 0); assert.equal(rewritten.centralExtra!.length, 0); }
    assert.deepEqual(Buffer.from(untouched.localExtra!), opaque);
    assert.deepEqual(Buffer.from(untouched.centralExtra!), opaque);
    assert.deepEqual((await execute("unzip", fs, ["-p", "sample.zip", "binary"])).stdout, binary);
  });
}
for (const destination of ["new.zip", "-"]) {
  test(`zip -X keeps forced ZIP64 essentials on ${destination}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-qXfz", destination, "binary"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = destination === "-" ? result.stdout : await fs.readFile("/work/new.zip");
    const archive = await readZipArchive(bytes, settings({}), new AbortController().signal);
    const entry = archive.entries[0]!;
    assert.equal(new DataView(entry.localExtra!.buffer, entry.localExtra!.byteOffset).getUint16(0, true), 1);
    assert.equal(entry.localExtra!.length, 20);
    assert.equal(entry.centralExtra!.length, 28);
  });
}

for (const option of ["-fd", "--force-descriptors"]) {
  test(`zip ${option} writes verifiable file descriptors and forces nonempty deflate`, async () => {
    const fs = await fixture();
    await fs.writeFile("/work/tiny", Buffer.from("a"));
    await fs.writeFile("/work/empty", Buffer.alloc(0));
    const result = await execute("zip", fs, ["-q", option, "descriptors.zip", "tiny", "empty", "folder"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/descriptors.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => [entry.name, entry.flags! & 8, entry.method]), [["tiny", 8, 8], ["empty", 8, 0], ["folder/", 0, 0]]);
    assert.deepEqual((await execute("unzip", fs, ["-p", "descriptors.zip", "tiny"])).stdout, Buffer.from("a"));
  });
}
for (const options of [["-fd", "-0"], ["-0fd"], ["-fd", "-Zstore"], ["-fd", "-nbin"]]) {
  test(`zip descriptor storage selection ${options.join(" ")}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-q", ...options, "descriptors.zip", "binary"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/descriptors.zip"), settings({}), new AbortController().signal);
    assert.equal(archive.entries[0]!.flags! & 8, 8);
    // The suffix 'bin' does not match 'binary'; forced DEFLATE should survive expansion.
    assert.equal(archive.entries[0]!.method, options.includes("-nbin") ? 8 : 0);
  });
}
test("zip forced descriptors support ZIP64, integrity testing and binary stdin", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qfdXfzT", "descriptors.zip", "-"], {}, { stdin: toByteSource(binary) });
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = await fs.readFile("/work/descriptors.zip");
  const archive = await readZipArchive(bytes, settings({}), new AbortController().signal);
  assert.equal(archive.entries[0]!.flags! & 8, 8);
  assert.equal(Buffer.from(bytes).readUInt16LE(4), 45);
  assert.deepEqual((await execute("unzip", fs, ["-p", "descriptors.zip"])).stdout, binary);
});
for (const option of ["-fd-", "--force-descriptors-"]) {
  test(`zip rejects nonnegatable descriptor switch ${option}`, async () => {
    const result = await execute("zip", await fixture(), ["-q", option, "descriptors.zip", "binary"]);
    assert.equal(result.exitCode, 16);
  });
}

test("zip -fd updates preserve descriptor absence on untouched members", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qfd", "sample.zip", "binary"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.find(entry => entry.name === "binary")!.flags! & 8, 8);
  assert.equal(archive.entries.find(entry => entry.name === "folder/data")!.flags! & 8, 0);
});

test("zip updates normalize existing descriptors on untouched members", async () => {
  const fs = await fixture(await archiveBytes(members, entries => { for (const entry of entries) entry.descriptors = true; }));
  const result = await execute("zip", fs, ["-q", "sample.zip", "binary"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.find(entry => entry.name === "binary")!.flags! & 8, 0);
  assert.equal(archive.entries.find(entry => entry.name === "folder/data")!.flags! & 8, 0);
});

for (const [options, pattern, expected] of [
  [["-ws"], "*.txt", ["a*b.txt", "a?b.txt", "a[b].txt", "one.txt"]],
  [["--wild-stop-dirs"], "folder/*.txt", ["folder/two.txt"]],
  [["-ws"], "**.txt", ["a*b.txt", "a?b.txt", "a[b].txt", "folder/sub/three.txt", "folder/two.txt", "one.txt"]],
  [["-ws"], "folder/**.txt", ["folder/sub/three.txt", "folder/two.txt"]],
  [["-ws"], "folder?two.txt", []],
  [["-ws"], "folder[t/]two.txt", ["folder/two.txt"]],
  [["-nw"], "*.txt", []],
  [["--no-wild"], "a*b.txt", ["a*b.txt"]],
  [["-nw"], "a[b].txt", ["a[b].txt"]],
  [["-nw"], "a?b.txt", ["a*b.txt", "a?b.txt"]],
  [["-nw", "-ws"], "folder?two.txt", []],
  [["-nw"], "a\\*b.txt", []],
] as const) {
  test(`zip wildcard controls ${options.join(" ")} ${pattern}`, async () => {
    const fs = await fixture();
    await fs.mkdir("/work/folder/sub", { recursive: true });
    for (const name of ["one.txt", "folder/two.txt", "folder/sub/three.txt", "a?b.txt", "a*b.txt", "a[b].txt"]) await fs.writeFile(`/work/${name}`, Buffer.from("x"));
    const result = await execute("zip", fs, ["-qrD", ...options, "selected.zip", ".", "-i", pattern]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/selected.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name).sort(), [...expected].sort());
  });
}
for (const option of ["-nw-", "-ws-", "--no-wild-", "--wild-stop-dirs-"]) {
  test(`zip rejects nonnegatable wildcard control ${option}`, async () => {
    assert.equal((await execute("zip", await fixture(), ["-q", option, "selected.zip", "binary"])).exitCode, 16);
  });
}

for (const [options, pattern, remaining] of [
  [["-nw"], "a*b.txt", ["a?b.txt", "folder/sub/three.txt", "folder/two.txt"]],
  [["-ws"], "folder/*.txt", ["a*b.txt", "a?b.txt", "folder/sub/three.txt"]],
  [["-ws"], "folder/**.txt", ["a*b.txt", "a?b.txt"]],
] as const) {
  test(`zip delete wildcard controls ${options.join(" ")} ${pattern}`, async () => {
    const initial = await archiveBytes(["a*b.txt", "a?b.txt", "folder/two.txt", "folder/sub/three.txt"].map(name => ({ name, body: binary })));
    const fs = await fixture(initial);
    const result = await execute("zip", fs, ["-qd", ...options, "sample.zip", pattern]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name).sort(), [...remaining].sort());
  });
}
test("zip wildcard directory control applies to exclusion patterns", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/top.txt", Buffer.from("x"));
  await fs.writeFile("/work/folder/nested.txt", Buffer.from("y"));
  const result = await execute("zip", fs, ["-qrDws", "selected.zip", ".", "-x", "*.txt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/selected.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.some(entry => entry.name === "top.txt"), false);
  assert.equal(archive.entries.some(entry => entry.name === "folder/nested.txt"), true);
});

for (const [options, patterns, expected] of [
  [["-R"], ["*.txt"], [".hidden.txt", "folder/sub/three.txt", "folder/two.txt", "other/folder/four.txt", "one.txt"]],
  [["--recurse-patterns"], ["folder/*.txt"], ["folder/two.txt", "other/folder/four.txt"]],
  [["-R"], ["folder/**.txt"], ["folder/two.txt", "other/folder/four.txt"]],
  [["-Rws"], ["*.txt"], [".hidden.txt", "folder/sub/three.txt", "folder/two.txt", "other/folder/four.txt", "one.txt"]],
  [["-R"], ["folder/"], ["folder/", "other/folder/"]],
  [["-R"], ["*.txt", "-i", "folder/*"], ["folder/sub/three.txt", "folder/two.txt"]],
  [["-R"], ["*.txt", "-x", "folder/*"], [".hidden.txt", "one.txt", "other/folder/four.txt"]],
] as const) {
  test(`zip recursive-pattern selection ${options.join(" ")} ${patterns.join(" ")}`, async () => {
    const fs = await fixture();
    await fs.mkdir("/work/folder/sub", { recursive: true });
    await fs.mkdir("/work/other/folder", { recursive: true });
    for (const name of [".hidden.txt", "one.txt", "folder/two.txt", "folder/sub/three.txt", "other/folder/four.txt"]) await fs.writeFile(`/work/${name}`, Buffer.from("x"));
    const result = await execute("zip", fs, ["-q", ...options, "recursive.zip", ...patterns]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/recursive.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name).sort(), [...expected].sort());
  });
}
for (const options of [["-R"], ["-rR", "*.txt"], ["-Rr", "*.txt"]]) {
  test(`zip rejects incomplete or conflicting recursive-pattern invocation ${options.join(" ")}`, async () => {
    const result = await execute("zip", await fixture(), ["-q", options[0]!, "recursive.zip", ...options.slice(1)]);
    assert.equal(result.exitCode, 16);
  });
}
test("zip recursive patterns with no matches leave archive unpublished", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qR", "recursive.zip", "*.absent"]);
  assert.equal(result.exitCode, 12);
  await assert.rejects(fs.stat("/work/recursive.zip"), { code: "ENOENT" });
});

for (const [env, options, expectedMethod] of [
  [{ ZIPOPT: "-q -0" }, [], 0],
  [{ ZIPOPT: "-q -9" }, ["-0"], 0],
  [{ ZIPOPT: "-q -0" }, ["-Zdeflate", "-9"], 8],
  [{ ZIPOPT: " \t\n", ZIP_OPTS: "-q -0" }, [], 0],
  [{ ZIPOPT: "-q -9", ZIP_OPTS: "-0" }, [], 8],
] as const) {
  test(`zip environment defaults ${JSON.stringify(env)} ${options.join(" ")}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, [...options, "defaults.zip", "folder/data"], {}, { env: { ...env } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    const archive = await readZipArchive(await fs.readFile("/work/defaults.zip"), settings({}), new AbortController().signal);
    assert.equal(archive.entries[0]!.method, expectedMethod);
  });
}
for (const [value, expected] of [
  ['-q -i "space name" @', ["space name"]],
  ['-q -i "space\\ name" @', ["space name"]],
  ["-q -i 'space name' @", []],
  ['-q -i space\\ name @', []],
  ['-q -i "space name"@', ["space name"]],
  ['-q -i "" @', []],
] as const) {
  test(`zip environment tokenization ${value}`, async () => {
    const fs = await fixture();
    await fs.writeFile("/work/space name", Buffer.from("x"));
    const result = await execute("zip", fs, ["defaults.zip", "space name", "binary"], {}, { env: { ZIPOPT: value } });
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/defaults.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), [...expected]);
  });
}
test("zip environment option errors and budgets happen before publication", async () => {
  for (const [env, options, expected] of [
    [{ ZIPOPT: "--unknown" }, {}, 16],
    [{ ZIPOPT: "-q".repeat(100) }, { limits: { maxArgumentBytes: 64 } }, 2],
    [{ ZIPOPT: "-q\0-r" }, {}, 2],
  ] as const) {
    const fs = await fixture();
    const result = await execute("zip", fs, ["defaults.zip", "binary"], options, { env: { ...env } });
    assert.equal(result.exitCode, expected);
    await assert.rejects(fs.stat("/work/defaults.zip"), { code: "ENOENT" });
  }
});


for (const [value, expected] of [
  ['"space name"', ["space name"]],
  ['"a\\b"', ["ab"]],
  ['a\\b', ["a\\b"]],
  ['"unclosed', ["unclosed"]],
  ['"a"b', ["a", "b"]],
  ['""', [""]],
  ["a\t b\n c\r d\v e\f f", ["a", "b", "c", "d", "e", "f"]],
  ["a\u00a0b", ["a\u00a0b"]],
  ['"日本語 名"', ["日本語 名"]],
  ['$(command)', ["$(command)"]],
] as const) {
  test(`ZIPOPT parser boundary ${JSON.stringify(value)}`, () => {
    assert.deepEqual(zipEnvironmentArguments({ ZIPOPT: value }, ["argv"], settings({})), [...expected, "argv"]);
  });
}
test("ZIPOPT raw whitespace and quotes count against combined argument budgets", () => {
  assert.throws(() => zipEnvironmentArguments({ ZIPOPT: " ".repeat(50) + '"-q"' }, ["archive.zip"], settings({ limits: { maxArgumentBytes: 64 } })), /argument byte limit/);
  assert.throws(() => zipEnvironmentArguments({ ZIPOPT: "-q", ZIP_OPTS: "-0" }, ["x".repeat(63)], settings({ limits: { maxArgumentBytes: 64 } })), /argument byte limit/);
});

test("zip ZIPOPT include list cannot consume archive arguments and fall back to filter mode", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["defaults.zip", "binary"], {}, { env: { ZIPOPT: '-q -i "binary"' } });
  assert.equal(result.exitCode, 16);
  assert.match(result.stdout.toString(), /nothing to select from/);
  await assert.rejects(fs.stat("/work/defaults.zip"), { code: "ENOENT" });
});

for (const [options, expected] of [
  [["-t", "2024-01-02"], ["at", "odd"]],
  [["-tt", "2024-01-02"], ["before"]],
  [["-t01022024"], ["at", "odd"]],
  [["--from-date=2024-1-2"], ["at", "odd"]],
  [["--before-date=2024-01-02junk"], ["before"]],
  [["-t2024-01-02:00:00:02"], ["at", "odd"]],
  [["-t2024-01-03", "-t2024-01-02"], ["at", "odd"]],
] as const) {
  test(`zip date selection ${options.join(" ")}`, async () => {
    const fs = await fixture();
    for (const [name, date] of [["before", "2024-01-01T23:59:58"], ["odd", "2024-01-01T23:59:59"], ["at", "2024-01-02T00:00:00"]]) {
      await fs.writeFile(`/work/${name}`, Buffer.from("x"));
      const stamp = new Date(date!).getTime();
      await fs.utimes!(`/work/${name}`, stamp, stamp);
    }
    const result = await execute("zip", fs, ["-q", ...options, "dates.zip", "before", "odd", "at"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/dates.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name).sort(), [...expected].sort());
  });
}
for (const date of ["invalid", "20240102", "2024-00-01", "2024-13-01", "2024-01-00", "2024-01-32"]) {
  test(`zip refuses invalid date ${date}`, async () => {
    const fs = await fixture();
    const result = await execute("zip", fs, ["-qt", date, "dates.zip", "binary"]);
    assert.equal(result.exitCode, 16);
    await assert.rejects(fs.stat("/work/dates.zip"), { code: "ENOENT" });
  });
}
test("zip dates preserve impossible calendar day ordering and empty interval nonpublication", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/march", Buffer.from("x"));
  const stamp = new Date("2024-03-01T00:00:00").getTime();
  await fs.utimes!("/work/march", stamp, stamp);
  assert.equal((await execute("zip", fs, ["-qt2024-02-31", "dates.zip", "march"])).exitCode, 0);
  const empty = await execute("zip", fs, ["-qt2024-03-01", "-tt2024-03-01", "empty.zip", "march", "-i*"]);
  assert.equal(empty.exitCode, 12);
  await assert.rejects(fs.stat("/work/empty.zip"), { code: "ENOENT" });
});


for (const input of ["2024-01-02", "2024-1-2", "01022024", "2024-01-02junk", "01022024junk", "2024-+1-+2", "2024-01-02:20:00:00"]) {
  test(`zip date parser accepts native field grammar ${input}`, () => {
    assert.equal(parseZipDate(input, "t"), parseZipDate("2024-01-02", "t"));
  });
}
for (const input of ["1979-01-01", "0000-01-01", "1-1-1", "010224"]) {
  test(`zip date parser clamps pre-DOS year ${input}`, () => {
    assert.equal(parseZipDate(input, "t"), parseZipDate("1980-01-01", "t"));
  });
}
test("zip date parser retains high-year magnitude and impossible calendar day order", () => {
  assert.ok(parseZipDate("2108-01-01", "t") > parseZipDate("2107-12-31", "t"));
  assert.ok(parseZipDate("2024-02-31", "t") < parseZipDate("2024-03-01", "t"));
  assert.throws(() => parseZipDate("2024-01-32", "tt"), /-tt option/);
});
for (const [options, remaining] of [
  [["-t2024-01-02"], ["before"]],
  [["-tt2024-01-02"], ["at"]],
] as const) {
  test(`zip deletion date interval ${options.join(" ")}`, async () => {
    const input = [{ name: "before", body: binary }, { name: "at", body: binary }];
    const initial = await archiveBytes(input, entries => {
      entries[0]!.modified = new Date("2024-01-01T23:59:58");
      entries[1]!.modified = new Date("2024-01-02T00:00:00");
    });
    const fs = await fixture(initial);
    const result = await execute("zip", fs, ["-qd", ...options, "sample.zip", "*"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await fs.readFile("/work/sample.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), [...remaining]);
  });
}
test("zip deletion date exclusion does not misreport an existing name as unmatched", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-dt2030-01-01", "sample.zip", "binary"]);
  assert.equal(result.exitCode, 12);
  assert.equal(result.stdout.toString().includes("name not matched"), false);
});

for (const action of ["-U", "--copy-entries"]) {
  test(`zip ${action} copies selected compressed members to separate output`, async () => {
    const fs = await fixture();
    const original = await fs.readFile("/work/sample.zip");
    const result = await execute("zip", fs, ["-q", action, "sample.zip", "folder/*", "--out=copy.zip"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), original);
    const archive = await readZipArchive(await fs.readFile("/work/copy.zip"), settings({}), new AbortController().signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), ["folder/", "folder/data"]);
    assert.deepEqual((await execute("unzip", fs, ["-p", "copy.zip", "folder/data"])).stdout, compressed);
  });
}
test("zip separate output supports ordinary updates without mutating input", async () => {
  const fs = await fixture();
  const original = await fs.readFile("/work/sample.zip");
  await fs.writeFile("/work/new", Buffer.from("new"));
  const result = await execute("zip", fs, ["-q", "sample.zip", "new", "-Ocopy"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), original);
  const archive = await readZipArchive(await fs.readFile("/work/copy.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.at(-1)!.name, "new");
});
test("zip copy defaults to all entries and applies include/exclude intersection", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qU", "sample.zip", "-Ocopy.zip", "-i", "folder/*", "-x", "folder/"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/copy.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["folder/data"]);
});
for (const [args, status] of [
  [["-U", "sample.zip"], 16],
  [["-U", "sample.zip", "-Osample.zip"], 16],
  [["-U", "missing.zip", "-Ocopy.zip"], 18],
  [["-U", "sample.zip", "absent", "-Ocopy.zip"], 12],
] as const) {
  test(`zip copy rejects ${args.join(" ")}`, async () => {
    const fs = await fixture();
    const original = await fs.readFile("/work/sample.zip");
    const result = await execute("zip", fs, ["-q", ...args]);
    assert.equal(result.exitCode, status);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), original);
    await assert.rejects(fs.stat("/work/copy.zip"), { code: "ENOENT" });
  });
}

test("zip output-only invocation copies all entries and replaces existing output bytes", async () => {
  const fs = await fixture();
  const input = await fs.readFile("/work/sample.zip");
  await fs.writeFile("/work/copy.zip", Buffer.from("not an archive"));
  const result = await execute("zip", fs, ["-q", "sample.zip", "--output-file=copy.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/copy.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), members.map(member => member.name));
  assert.deepEqual(await fs.readFile("/work/sample.zip"), input);
});
test("zip copy does not read member source files", async () => {
  const fs = await fixture();
  const reads: string[] = [];
  const view = new Proxy(fs, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property === "readFile" || property === "readStream" || property === "openReadFile") return (path: string, options: unknown) => {
      if (path === "/work/sample.zip") reads.push(path);
      else assert.ok(path.startsWith("/work/.zip-metadata-"), `member source read: ${path}`);
      return value.call(target, path, options);
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await execute("zip", view, ["-qU", "sample.zip", "-Ocopy.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(reads, ["/work/sample.zip"]);
});
test("zip copy with absent input directory returns native file-not-found status", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qU", "absent/source.zip", "-Ocopy.zip"]);
  assert.equal(result.exitCode, 18);
  await assert.rejects(fs.stat("/work/copy.zip"), { code: "ENOENT" });
});


test("zip copy progress matches native member names without source compression reporting", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-U", "sample.zip", "folder/*", "-Ocopy.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), " copying: folder/\n copying: folder/data\n");
});

test("zip separate output refuses absent input archive parent", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-q", "absent/source.zip", "binary", "-Ocopy.zip"]);
  assert.equal(result.exitCode, 18);
  await assert.rejects(fs.stat("/work/copy.zip"), { code: "ENOENT" });
});


test("zip --out requires existing input even for adding files", async () => {
  const fs = await fixture();
  assert.equal((await execute("zip", fs, ["-q", "missing.zip", "binary", "-Ocopy.zip"])).exitCode, 18);
  await assert.rejects(fs.stat("/work/copy.zip"), { code: "ENOENT" });
});
test("zip stdout archive ignores --out path and emits a valid binary stream", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-q", "-", "binary", "-Oabsent/copy.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(result.stdout, settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["binary"]);
  await assert.rejects(fs.stat("/work/absent/copy.zip"), { code: "ENOENT" });
});

test("zip copy accepts empty output basename as native .zip filename", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qU", "sample.zip", "-O", ""]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.length, members.length);
});

for (const option of ["-MM", "--must-match"]) {
  test(`zip ${option} missing operand prevents archive publication`, async () => {
    const fs = await fixture();
    const original = await fs.readFile("/work/sample.zip");
    const result = await execute("zip", fs, ["-q", option, "sample.zip", "binary", "missing"]);
    assert.equal(result.exitCode, 18);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), original);
  });
}
test("zip must-match recognizes archive-only names and pattern matches", async () => {
  const fs = await fixture(await archiveBytes([{ name: "archive-only.txt", body: binary }]));
  for (const operand of ["archive-only.txt", "*.txt"]) {
    const result = await execute("zip", fs, ["-qMM", "sample.zip", operand]);
    assert.equal(result.exitCode, 12);
  }
});
test("zip must-match deletion refuses absent names without modifying archive", async () => {
  const fs = await fixture();
  const original = await fs.readFile("/work/sample.zip");
  const result = await execute("zip", fs, ["-qMMd", "sample.zip", "binary", "missing"]);
  assert.equal(result.exitCode, 18);
  assert.deepEqual(await fs.readFile("/work/sample.zip"), original);
});
test("zip must-match filters do not require every filter pattern to match", async () => {
  const fs = await fixture();
  const result = await execute("zip", fs, ["-qMM", "empty.zip", "binary", "-iabsent"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await fs.readFile("/work/empty.zip"), settings({}), new AbortController().signal);
  assert.equal(archive.entries.length, 0);
  assert.equal((await execute("zip", fs, ["-qMMd", "sample.zip", "binary", "-t2030-01-01"])).exitCode, 12);
});
for (const option of ["-MM-", "--must-match-"]) {
  test(`zip must-match is nonnegatable ${option}`, async () => {
    assert.equal((await execute("zip", await fixture(), ["-q", option, "new.zip", "binary"])).exitCode, 16);
  });
}
test("zip must-match stdout failure emits no partial binary archive", async () => {
  const result = await execute("zip", await fixture(), ["-qMM", "-", "binary", "missing"]);
  assert.equal(result.exitCode, 18);
  assert.equal(result.stdout.length, 0);
  assert.match(result.stderr, /File not found/);
});
test("zip must-match copy misses retain native Nothing-to-do status", async () => {
  assert.equal((await execute("zip", await fixture(), ["-qMMU", "sample.zip", "absent", "-Ocopy.zip"])).exitCode, 12);
});

for (const failure of ["inspect", "read"]) {
  test(`zip must-match unreadable source during ${failure} leaves input archive unchanged`, async () => {
    const fs = await fixture();
    const original = await fs.readFile("/work/sample.zip");
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    const view = new Proxy(fs, { get(target, property) {
      const value = Reflect.get(target, property);
      if (failure === "inspect" && property === "realpath") return (path: string, options: unknown) => {
        if (path === "/work/binary") throw denied;
        return value.call(target, path, options);
      };
      if (failure === "read" && property === "openReadFile") return (path: string, options: unknown) => {
        if (path === "/work/binary") throw denied;
        return value.call(target, path, options);
      };
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await execute("zip", view, ["-qMM", "sample.zip", "folder/data", "binary"]);
    assert.equal(result.exitCode, 18);
    assert.deepEqual(await fs.readFile("/work/sample.zip"), original);
  });
}

test("zip must-match archive fallback uses junk-path names", async () => {
  const fs = await fixture(await archiveBytes([{ name: "archive-only.txt", body: binary }]));
  for (const operand of ["folder/archive-only.txt", "folder/*.txt"]) {
    assert.equal((await execute("zip", fs, ["-qMMj", "sample.zip", operand])).exitCode, 12);
  }
});
