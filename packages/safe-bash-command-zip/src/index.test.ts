import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, createS3FuseFileSystem, MockS3Client, createS3Transport, createWebDavFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, collectBytes, createCommandArguments, toByteSource, type CommandDefinition, type FuseFileSystem } from "safe-bash-contracts";
import { readZipArchive, decodeZipEntry } from "safe-bash-zip-engine/zip-format";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { createZipCommand, createZipCommands, zipCommands } from "./index.js";

test("zip reads WebDAV sources without retained identity", async () => {
  const fs = createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/",
    fetch: async (url, init) => {
      const directory = new URL(url).pathname === "/dav/";
      if (init.method === "GET") return new Response("hello");
      assert.equal(init.method, "PROPFIND");
      return new Response('<d:multistatus xmlns:d="DAV:"><d:response><d:href>'
        + (directory ? "/dav/" : "/dav/hello.txt")
        + '</d:href><d:propstat><d:prop><d:resourcetype>'
        + (directory ? "<d:collection/>" : "")
        + '</d:resourcetype><d:getcontentlength>' + (directory ? 0 : 5)
        + '</d:getcontentlength><d:getlastmodified>Wed, 26 Aug 2026 12:00:00 GMT</d:getlastmodified>'
        + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>', { status: 207 });
    },
  });
  const result = await run(createZipCommand(), ["-0", "-", "hello.txt"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("hello"));
});

for (const scenario of ["unchanged", "source changes", "destination lacks receipt"] as const) test(`zip unversioned source preserves metadata and publication checks: ${scenario}`, async () => {
  const memory = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode("hello");
  await writeFuseFile(memory, "/input", bytes);
  const seeded = await run(createZipCommand(), ["-0", "/seed.zip", "/input"], "", memory);
  assert.equal(seeded.exitCode, 0, seeded.stderr);
  const input = await memory.lookup(memory.root, new TextEncoder().encode("input"));
  if (scenario === "destination lacks receipt") await writeFuseFile(memory, "/archive.zip", new TextEncoder().encode("keep"));
  const destination = scenario === "destination lacks receipt"
    ? await memory.lookup(memory.root, new TextEncoder().encode("archive.zip")) : undefined;
  let changed = false;
  const fs: FuseFileSystem = {
    ...memory,
    async lookup(parent, name, options) {
      const entry = await memory.lookup(parent, name, options), attr = { ...entry.attr };
      if (entry.ino === input.ino || entry.ino === destination?.ino) delete attr.revision;
      return { ...entry, attr };
    },
    async getattr(ino, fh, options) {
      const attr = { ...await memory.getattr(ino, fh, options) };
      if (ino === input.ino || ino === destination?.ino) {
        assert.equal(options?.expected, undefined);
        delete attr.revision;
      }
      return attr;
    },
    async read(ino, fh, offset, count, options) {
      const chunk = await memory.read(ino, fh, offset, count, options);
      if (ino === input.ino && scenario === "source changes" && !changed) {
        changed = true;
        await writeFuseFile(memory, "/input", new TextEncoder().encode("changed"));
      }
      return chunk;
    },
  };
  try {
    const result = await run(createZipCommand(), ["-0", "/seed.zip", "/input", "--out", "/archive.zip"], "", fs);
    if (scenario === "unchanged") {
      assert.equal(result.exitCode, 0, result.stderr);
      const signal = new AbortController().signal, limits = settings({});
      const archive = await readZipArchive(await readFuseFile(memory, "/archive.zip"), limits, signal);
      assert.deepEqual(archive.entries.map(entry => entry.name), ["input"]);
      assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), bytes);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, scenario === "source changes" ? /source changed/ : /publication requires a revision receipt/);
      if (destination) assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/archive.zip")), "keep");
      else await assert.rejects(statFusePath(memory, "/archive.zip"), { code: "ENOENT" });
    }
  } finally {
    await memory.forget(input.ino, 1);
    if (destination) await memory.forget(destination.ino, 1);
    await memory.destroy();
  }
});

async function run(command: CommandDefinition, args: string[], input = "", fs: FuseFileSystem = createMemoryFuseFileSystem()) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const chunks: Uint8Array[] = [];
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { chunks.push(Uint8Array.from(bytes)); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr, stdoutBytes: Buffer.concat(chunks) };
}

for (const recursive of [false, true]) {
  for (const junkPaths of [false, true]) {
    for (const pattern of ["sub/README.md", "README.md", "*.md", "sub/*.md", "sub/README.*", "sub/READM?.md", "sub/[R]EADME.md"]) {
      for (const option of ["-i", "-x"]) {
        test(`zip filters ${pattern} with ${option} (recursive=${recursive}, junkPaths=${junkPaths})`, async () => {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/sub");
          await writeFuseFile(fs, "/sub/README.md", new TextEncoder().encode("readme"));
          await writeFuseFile(fs, "/sub/keep.txt", new TextEncoder().encode("keep"));
          const matches = junkPaths ? pattern === "*.md" || pattern === "sub/*.md" : pattern !== "README.md";
          const prefix = junkPaths ? "" : "sub/";
          const expected = option === "-i"
            ? matches ? [`${prefix}README.md`] : []
            : [...(recursive && !junkPaths ? ["sub/"] : []), ...(!matches ? [`${prefix}README.md`] : []), `${prefix}keep.txt`];
          const result = await run(createZipCommand(), [
            ...(recursive ? ["-r"] : []), ...(junkPaths ? ["-j"] : []), "a.zip",
            ...(recursive ? ["sub"] : ["sub/README.md", "sub/keep.txt"]), option, pattern,
          ], "", fs);
          assert.equal(result.exitCode, 0, result.stderr);
          const archive = await readZipArchive(await readFuseFile(fs, "/a.zip"), settings({}), new AbortController().signal);
          assert.deepEqual(archive.entries.map(entry => entry.name), expected);
        });
      }
    }
  }
}

test("standalone zip works with only portable filesystem and command contracts", async () => {
  assert.equal(createZipCommand().name, "zip");
  assert.ok(createZipCommands().some(command => command.name === "zip"));
  assert.equal(zipCommands().name, "zip-commands");
  const result = await run(createZipCommand(), ["--help"], "");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
});

for (const destination of ["-", "/new.zip"]) test(`zip creates ${destination} from S3 sources`, async () => {
  const fs = createS3FuseFileSystem({ bucket: "test", transport: createS3Transport(new MockS3Client({ buckets: ["test"] }), { conditionalPut: true, streamingRead: true }) });
  await writeFuseFile(fs, "/hello.txt", new TextEncoder().encode("hello"));
  const result = await run(createZipCommand(), ["-0", destination, "hello.txt"], "", fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const signal = new AbortController().signal;
  const limits = settings({});
  const archive = await readZipArchive(destination === "-" ? result.stdoutBytes : await readFuseFile(fs, destination), limits, signal);
  assert.equal(archive.entries.length, 1);
  assert.equal(archive.entries[0]!.name, "hello.txt");
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), new TextEncoder().encode("hello"));
});

for (const encrypted of [false, true]) test(`zip streams file creation and updates (encrypted=${encrypted})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array(300000).fill(65));
  await writeFuseFile(fs, "/b", new Uint8Array(300000).fill(66));
  let largest = 0;
  const core = fs;
  const view: FuseFileSystem = { ...core, async write(...args) {
    largest = Math.max(largest, args[3].length);
    await Promise.resolve();
    return core.write!(...args);
  } };
  const command = createZipCommand({ limits: { maxInputMemoryBytes: 1024, maxBufferedFileBytes: 1024 }, zipHost: { entropy: async size => new Uint8Array(size).fill(7) } });
  const flags = encrypted ? ["--encryption=aes-256-ae2", "-P", "secret"] : [];
  for (const file of ["a", "b"]) {
    const result = await run(command, [...flags, "/archive.zip", file], "", view);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.ok(largest > 0 && largest <= 65536);
  const archive = await readZipArchive(await readFuseFile(fs, "/archive.zip"), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["a", "b"]);
});

test("recursive ZIP spills member metadata without archiving invocation scratch", async () => {
  const fs = createMemoryFuseFileSystem();
  for (let index = 0; index < 140; index++) await writeFuseFile(fs, `/file-${String(index).padStart(3, "0")}`, Uint8Array.of(index));
  let largest = 0, active = 0, maximum = 0, registrations = 0;
  const core = fs;
  const sourceHandles = new Set<Awaited<ReturnType<FuseFileSystem["open"]>>>();
  const view: FuseFileSystem = { ...core,
    async open(...args) { const handle = await core.open(...args); sourceHandles.add(handle); active++; maximum = Math.max(maximum, active); return handle; },
    async read(...args) { largest = Math.max(largest, args[3]); return core.read(...args); },
    async release(...args) { await core.release(...args); if (sourceHandles.delete(args[1])) active--; },
  };
  const command = createZipCommand({ limits: { chunkSize: 1024, maxBufferedFileBytes: 1024 } });
  for (let pass = 0; pass < 2; pass++) {
    const values = createCommandArguments(["-qr", "archive.zip", "."]);
    let diagnostic = "";
    const result = await command.execute({ command: "zip", args: values.args, argumentValues: values, cwd: "/", env: {}, fs: view,
      stdin: toByteSource(""), signal: new AbortController().signal, stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }, registerCleanup() { registrations++; },
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(active, 0);
    const archive = await readZipArchive(await readFuseFile(fs, "/archive.zip"), settings({}), new AbortController().signal);
    assert.equal(archive.entries.length, 140);
    assert.ok(archive.entries.every(entry => entry.name.startsWith("file-")));
    assert.equal((await readFuseDirectory(fs, "/")).length, 141);
  }
  assert.ok(largest <= 1024, `range read ${largest}`);
  assert.ok(maximum <= 64, `outstanding retained handles ${maximum}`);
  assert.ok(registrations <= 8, `lifetime callbacks ${registrations}`);
});

for (const flags of [[], ["-X"], ["-X-"], ["-0"], ["--encryption=aes-256-ae2", "-P", "secret"]]) {
  test(`zip records source access time in local timestamps (${flags.join(" ")})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/guide.md", new TextEncoder().encode("guide"));
    await setattrFusePath(fs, "/guide.md", { atimeNs: 1900000123000000000n, mtimeNs: 1700000001000000000n });
    const command = createZipCommand({ zipHost: { entropy: async size => new Uint8Array(size).fill(7) } });
    const result = await run(command, ["-q", ...flags, "a.zip", "guide.md"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const archive = await readZipArchive(await readFuseFile(fs, "/a.zip"), settings({}), new AbortController().signal);
    const entry = archive.entries[0]!;
    for (const [extra, central] of [[entry.localExtra!, false], [entry.centralExtra!, true]] as const) {
      const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
      let timestamp: Uint8Array | undefined;
      for (let offset = 0; offset < extra.length;) {
        const length = view.getUint16(offset + 2, true);
        if (view.getUint16(offset, true) === 0x5455) timestamp = extra.subarray(offset + 4, offset + 4 + length);
        offset += 4 + length;
      }
      if (flags.includes("-X")) assert.equal(timestamp, undefined);
      else {
        assert.ok(timestamp);
        const time = new DataView(timestamp.buffer, timestamp.byteOffset, timestamp.byteLength);
        assert.equal(timestamp.length, central ? 5 : 9);
        assert.equal(timestamp[0], central ? 1 : 3);
        assert.equal(time.getInt32(1, true), 1700000001);
        if (!central) assert.equal(time.getInt32(5, true), 1900000123);
      }
    }
  });
}

for (const flags of [[], ["-X"], ["-X-"], ["-0"], ["--encryption=aes-256-ae2", "-P", "secret"]]) {
  for (const owner of [{ uid: 0, gid: 0 }, { uid: 501, gid: 20 }, {}]) {
    test(`zip records only virtual owner IDs (${JSON.stringify(owner)}, ${flags.join(" ")})`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/guide.md", new TextEncoder().encode("guide"));
      const core = fs;
      const attributes = (stat: Awaited<ReturnType<FuseFileSystem["getattr"]>>) => {
        const result = { ...stat };
        delete result.uid; delete result.gid;
        return { ...result, ...owner };
      };
      const view: FuseFileSystem = { ...core,
        async lookup(...args) { const entry = await core.lookup(...args); return { ...entry, attr: attributes(entry.attr) }; },
        async getattr(...args) { return attributes(await core.getattr(...args)); },
      };
      const command = createZipCommand({ zipHost: { entropy: async size => new Uint8Array(size).fill(7) } });
      const result = await run(command, ["-q", ...flags, "a.zip", "guide.md"], "", view);
      assert.equal(result.exitCode, 0, result.stderr);
      const archive = await readZipArchive(await readFuseFile(fs, "/a.zip"), settings({}), new AbortController().signal);
      for (const extra of [archive.entries[0]!.localExtra!, archive.entries[0]!.centralExtra!]) {
        const data = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
        const owners: Uint8Array[] = [];
        for (let offset = 0; offset < extra.length;) {
          const length = data.getUint16(offset + 2, true);
          if (data.getUint16(offset, true) === 0x7875) owners.push(extra.subarray(offset + 4, offset + 4 + length));
          offset += 4 + length;
        }
        if (flags.includes("-X") || owner.uid === undefined) assert.equal(owners.length, 0);
        else {
          assert.equal(owners.length, 1);
          const field = owners[0]!;
          assert.equal(field[0], 1);
          assert.equal(field[1], 4);
          assert.equal(field[6], 4);
          const ids = new DataView(field.buffer, field.byteOffset, field.byteLength);
          const stat = owner;
          assert.equal(ids.getUint32(2, true), stat.uid);
          assert.equal(ids.getUint32(7, true), stat.gid);
        }
      }
    });
  }
}

for (const scratch of [false, true]) test(`recursive ZIP preserves a BOM in child names, scratch=${scratch}`, async () => {
  const memory = createMemoryFuseFileSystem(), core = memory;
  await mkdirFusePath(memory, '/input');
  await writeFuseFile(memory, '/input/\ufeffx', new TextEncoder().encode('BOM name'));
  await writeFuseFile(memory, '/input/x', new TextEncoder().encode('plain name'));
  const fs = { ...core,
    async getattr(...args: Parameters<typeof core.getattr>) { return { ...await core.getattr(...args), anonymousFiles: scratch }; },
    async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); return { ...entry, attr: { ...entry.attr, anonymousFiles: scratch } }; },
  };
  const result = await run(createZipCommand(), ['-qr', 'archive.zip', 'input'], '', fs);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await readFuseFile(memory, '/archive.zip'), settings({}), new AbortController().signal);
  assert.deepEqual(archive.entries.map(entry => entry.name).sort(), ['input/', 'input/x', 'input/\ufeffx'].sort());
});

for (const scratch of [false, true]) test(`recursive ZIP refuses slash-containing directory entries, scratch=${scratch}`, async () => {
  const memory = createMemoryFuseFileSystem(), core = memory;
  const directory = await core.mkdir!(core.root, new TextEncoder().encode('input'), 0o755);
  const file = await core.create!(directory.ino, new TextEncoder().encode("file"), { flag: 'wx' });
  await core.release(file.ino, file.fh); await core.forget(file.ino, 1); await core.forget(directory.ino, 1);
  const fs = { ...core,
    async readdir(...args: Parameters<typeof core.readdir>) { const page = await core.readdir(...args); return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Uint8Array.of(47) })) }; },
    async getattr(...args: Parameters<typeof core.getattr>) { return { ...await core.getattr(...args), anonymousFiles: scratch }; },
    async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); return { ...entry, attr: { ...entry.attr, anonymousFiles: scratch } }; },
  };
  const result = await run(createZipCommand(), ['-qr', 'archive.zip', 'input'], '', fs);
  assert.equal(result.exitCode, 11);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /zip error: Read error \(.*(?:EIO|invalid filesystem directory entry)/);
  await assert.rejects(statFusePath(memory, '/archive.zip'), { code: 'ENOENT' });
});

for (const destination of ["archive.zip", "-"]) for (const method of ["bzip2", "deflate", "store"]) test(`zip -ll converts CRLF before ${method} compression to ${destination}`, async () => {
  const fs = createMemoryFuseFileSystem();
  // Info-ZIP 3.0 -ll: CRLF text becomes LF; a lone CR is retained.
  const input = "first line\r\nsecond line\r\nwith a lone\rcarriage return\n".repeat(64);
  const expected = input.replaceAll("\r\n", "\n");
  await writeFuseFile(fs, "/text.txt", new TextEncoder().encode(input));
  try {
    const result = await run(createZipCommand({ limits: { chunkSize: 512, maxBufferedFileBytes: 128, maxInputMemoryBytes: 512 } }),
      ["-q", "-ll", "-Z", method, destination, "text.txt"], "", fs);
    assert.equal(result.exitCode, 0, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    if (destination !== "-") assert.equal(result.stdout, "");
    const signal = new AbortController().signal, limits = settings({});
    const archive = await readZipArchive(destination === "-" ? result.stdoutBytes : await readFuseFile(fs, "/archive.zip"), limits, signal);
    assert.equal(archive.entries.length, 1);
    const entry = archive.entries[0]!;
    assert.equal(entry.name, "text.txt");
    assert.equal(entry.method, method === "bzip2" ? 12 : method === "deflate" ? 8 : 0);
    assert.equal(entry.size, new TextEncoder().encode(expected).length);
    assert.equal(new TextDecoder().decode(await collectBytes(decodeZipEntry(entry, limits, signal), { signal })), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/text.txt")), input);
  } finally { await fs.destroy(); }
});

for (const action of ["create", "copy", "delete"] as const) for (const display of ["normal", "quiet", "quiet log"] as const) {
  test(`zip ${action} preserves progress counts and bytes with ${display} output`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/a", new TextEncoder().encode("abc"));
      await writeFuseFile(fs, "/b", new TextEncoder().encode("12345"));
      if (action !== "create") {
        const seed = await run(createZipCommand(), ["-q", "-0", "seed.zip", "a", "b"], "", fs);
        assert.equal(seed.exitCode, 0, seed.stdout + seed.stderr);
      }
      const args = action === "create" ? ["-0", "result.zip", "a", "b"]
        : action === "copy" ? ["-U", "seed.zip", "--out", "result.zip"]
        : ["-d", "seed.zip", "a", "--out", "result.zip"];
      const result = await run(createZipCommand(), [
        "-dc", "-db", ...(display === "normal" ? [] : ["-q"]),
        ...(display === "quiet log" ? ["-lf", "progress.log", "-li"] : []), ...args,
      ], "", fs);
      assert.equal(result.exitCode, 0, result.stdout + result.stderr);
      assert.equal(result.stderr, "");
      const expected = action === "delete" ? "  0/  1 [   0/   3] deleting: a\n"
        : action === "copy" ? "  0/  2 [   0/   8]  copying: a\n  1/  1 [   3/   5]  copying: b\n"
        : "  0/  2 [   0/   8]   adding: a (stored 0%)\n  1/  1 [   3/   5]   adding: b (stored 0%)\n";
      assert.equal(result.stdout, display === "normal" ? expected : "");
      if (display === "quiet log") assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/progress.log")), expected);
      const signal = new AbortController().signal, limits = settings({});
      const archive = await readZipArchive(await readFuseFile(fs, "/result.zip"), limits, signal);
      assert.deepEqual(archive.entries.map(entry => entry.name), action === "delete" ? ["b"] : ["a", "b"]);
      for (const entry of archive.entries) {
        assert.equal(new TextDecoder().decode(await collectBytes(decodeZipEntry(entry, limits, signal), { signal })), entry.name === "a" ? "abc" : "12345");
      }
    } finally { await fs.destroy(); }
  });
}

// Recorded with Info-ZIP 3.0 (Unix): store reads use 16 KiB buffers.
for (const [size, interval, dots] of [[1, "32k", "."], [32768, "32k", ".."], [65536, "64k", "."]] as const) {
  test(`zip native store progress ${size}/${interval}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new Uint8Array(size));
    const result = await run(createZipCommand(), ["-0", "-ds", interval, "a.zip", "input"], "", fs);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `  adding: input ${dots} (stored 0%)\n`);
    assert.equal(result.stderr, "");
    assert.ok((await readFuseFile(fs, "/a.zip")).length > size);
  });
}

test("zip categorizes an invalid existing archive without replacing it", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bad.zip", new TextEncoder().encode("invalid"));
  await writeFuseFile(fs, "/input", new Uint8Array([1]));
  const result = await run(createZipCommand(), ["bad.zip", "input"], "", fs);
  assert.equal(result.exitCode, 3);
  assert.match(result.stdout, /zip error: Zip file structure invalid \(bad.zip\)/);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/bad.zip")), "invalid");
});

test("zip categorizes an unavailable output parent", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array([1]));
  const result = await run(createZipCommand(), ["missing/a.zip", "input"], "", fs);
  assert.equal(result.exitCode, 15);
  assert.match(result.stdout, /zip error: Could not create output file \(missing\/a.zip\)/);
  assert.equal(result.stderr, "");
  await assert.rejects(readFuseFile(fs, "/missing/a.zip"), { code: "ENOENT" });
});

test("zip emits delayed scan progress and suppresses it with quiet", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  for (const quiet of [false, true]) {
    const memory = createMemoryFuseFileSystem();
    const names = Array.from({ length: 200 }, (_, i) => `file${i}`);
    for (const name of names) await writeFuseFile(memory, `/${name}`, new Uint8Array());
    const fs: FuseFileSystem = { ...memory, async lookup(parent, name, options) {
      t.mock.timers.tick(100);
      return memory.lookup(parent, name, options);
    } };
    const result = await run(createZipCommand(), [...(quiet ? ["-q"] : []), "-sf", "a.zip", ...names], "", fs);
    assert.equal(result.exitCode, 0);
    if (quiet) assert.ok(!result.stdout.includes("Scanning files"));
    else assert.match(result.stdout, /Scanning files \.\n/);
    await assert.rejects(readFuseFile(fs, "/a.zip"), { code: "ENOENT" });
  }
});

for (const chunkSize of [512, 65536]) test(`zip global buffer dots ignore transport chunks ${chunkSize}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array(100000));
  const result = await run(createZipCommand({ limits: { chunkSize } }), ["-0", "-q", "-dg", "-ds", "32k", "a.zip", "input"], "", fs);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, " ......\n");
  assert.equal(result.stderr, "");
});

for (const [code, status, label] of [["ENOSPC", 14, "Error writing to zip file"], ["EACCES", 15, "Could not create output file"]] as const) {
  test(`zip publication error ${code} keeps the original archive`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", new Uint8Array([1]));
    assert.equal((await run(createZipCommand(), ["a.zip", "input"], "", memory)).exitCode, 0);
    const before = await readFuseFile(memory, "/a.zip");
    const fs: FuseFileSystem = { ...memory, async publish() { throw new FsError(code); } };
    const result = await run(createZipCommand(), ["a.zip", "input"], "", fs);
    assert.equal(result.exitCode, status);
    assert.ok(result.stdout.includes(`zip error: ${label}`));
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(memory, "/a.zip"), before);
  });
}

// Info-ZIP's built-in deflate advances dots when its sliding window moves.
for (const [size, dots] of [[32768, ""], [65536, "."], [100000, ".."]] as const) {
  test(`zip deflate window progress ${size}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new Uint8Array(size).fill(97));
    const result = await run(createZipCommand(), ["-1", "-ds", "32k", "a.zip", "input"], "", fs);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `  adding: input ${dots ? `${dots} ` : ""}(deflated 100%)\n`);
    assert.equal(result.stderr, "");
  });
}
