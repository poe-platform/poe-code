import { type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  agentCommands, byteCommands, CommandRegistry, createAgentCommands, createByteCommands,
  createMemoryFuseFileSystem, Shell, toByteSource,
  type ByteSource, type CommandDefinition,
} from "../../../src/index.js";
import { createEncodingCommands } from "../../../src/commands/bytes/encoding/index.js";
import { createChecksumCommands } from "../../../src/commands/bytes/checksums/index.js";



const encoder = new TextEncoder();

for (const name of ["base64", "base32", "sha512sum", "sha384sum", "sha256sum", "sha224sum", "sha1sum", "md5sum", "cksum"]) {
  test(`${name} enforces Shell input limits for files, stdin and substitutions`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", encoder.encode("hello"));
    for (const command of [`${name} /input`, `${name} < /input`, `printf hello | ${name}`, `echo $(${name} /input)`]) {
      const shell = new Shell({ fs: fs, limits: { maxInputBytes: 4 } }).use(agentCommands());
      try {
        if (command.includes(" < ")) {
          const result = await shell.exec(command);
          assert.equal(result.exitCode, 1, command);
          assert.match(result.stderr, /EFBIG/, command);
        } else await assert.rejects(shell.exec(command), /maxInputBytes/, command);
      } finally { await shell.dispose(); }
    }
    const shell = new Shell({ fs: fs, limits: { maxInputBytes: 5 } }).use(agentCommands());
    try { assert.equal((await shell.exec(`${name} /input`)).exitCode, 0); }
    finally { await shell.dispose(); }
  });
}

async function run(
  definitions: readonly CommandDefinition[], name: string, args: readonly string[] = [],
  stdin: ByteSource = toByteSource(""), fs: FuseFileSystem = createMemoryFuseFileSystem(),
  signal = new AbortController().signal,
) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await definitions.find(command => command.name === name)!.execute({
    command: name, args, stdin, fs, cwd: "/", env: {}, signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

function definitions(maxInputBytes: number) {
  return createByteCommands({ encoding: { limits: { maxInputBytes } }, checksums: { limits: { maxInputBytes } } });
}

for (const name of ["base64", "base32", "xxd", "od", "sha512sum", "sha384sum", "sha224sum", "sha256sum", "sha1sum", "md5sum", "cksum"]) {
  test(`${name} accepts the exact input cap and rejects the next byte before processing`, async () => {
    const args = name === "base64" || name === "base32" ? ["-di"] : name === "xxd" ? ["-p"] : name === "od" ? ["-An", "-tx1"] : [];
    const commands = definitions(8);
    const exact = await run(commands, name, args, toByteSource(new Uint8Array(8).fill(33)));
    assert.equal(exact.exitCode, 0, exact.stderr);
    let closed = false;
    const source = (async function* () {
      try { yield new Uint8Array(9).fill(33); assert.fail("read after overflowing chunk"); }
      finally { closed = true; }
    })();
    const overflow = await run(commands, name, args, source);
    assert.equal(overflow.exitCode, 1);
    assert.match(overflow.stderr, /EFBIG/);
    assert.equal(overflow.stdout.length, 0);
    assert.equal(closed, true);
  });
}

for (const [name, args] of [["xxd", ["-s9", "-l0"]], ["od", ["-j9", "-N0", "-An"]]] as const) {
  test(`${name} counts discarded prefix bytes`, async () => {
    const result = await run(definitions(8), name, args, toByteSource(new Uint8Array(9)));
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EFBIG/);
    assert.equal(result.stdout.length, 0);
  });
}

test("zero-byte limits accept EOF and zero-count commands do not acquire input", async () => {
  const commands = definitions(0);
  for (const name of ["base64", "base32", "xxd", "od", "sha512sum", "sha384sum", "sha224sum", "sha256sum", "sha1sum", "md5sum", "cksum"]) {
    const empty = (async function* () { yield new Uint8Array(); yield new Uint8Array(); })();
    const result = await run(commands, name, [], empty);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/unread", new Uint8Array());
  fs.open = async () => { assert.fail("zero-count command acquired file input"); };
  for (const [name, args] of [["xxd", ["-l0", "/unread"]], ["od", ["-N0", "/unread"]]] as const) {
    assert.equal((await run(commands, name, args, toByteSource(""), fs)).exitCode, 0);
  }
  const overflow = await run(commands, "sha256sum", [], toByteSource("a"));
  assert.equal(overflow.exitCode, 1);
  assert.match(overflow.stderr, /EFBIG/);
});

test("od shares input admission across file operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", new Uint8Array(4));
  await writeFuseFile(fs, "/second", new Uint8Array(5));
  await writeFuseFile(fs, "/never", new Uint8Array(1));
  const opened: string[] = [];
  const lookup = fs.lookup.bind(fs);
  fs.lookup = (parent, name, options) => { opened.push(`/${new TextDecoder().decode(name)}`); return lookup(parent, name, options); };
  const result = await run(definitions(8), "od", ["-An", "-tx1", "/first", "/second", "/never"], toByteSource(""), fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EFBIG/);
  assert.deepEqual(opened, ["/first", "/second"]);
});

for (const algorithm of ["sha512", "sha384", "sha224", "sha256"]) {
  test(`${algorithm}: checksum generation stops acquiring operands after cumulative overflow`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/first", new Uint8Array(4));
    await writeFuseFile(fs, "/second", new Uint8Array(5));
    await writeFuseFile(fs, "/never", new Uint8Array(1));
    const opened: string[] = [];
    const lookup = fs.lookup.bind(fs);
    fs.lookup = (parent, name, options) => { opened.push(`/${new TextDecoder().decode(name)}`); return lookup(parent, name, options); };
    const result = await run(definitions(8), `${algorithm}sum`, ["/first", "/second", "/never"], toByteSource(""), fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EFBIG/);
    assert.deepEqual(opened, ["/first", "/second"]);
    assert.equal(result.stdout.toString().split("\n").filter(Boolean).length, 1);
  });

  for (const tag of [false, true]) test(`${algorithm}: ${tag ? "tagged" : "default"} manifests and referenced bytes share one exact invocation cap`, async () => {
    const fs = createMemoryFuseFileSystem();
    const payload = encoder.encode("data");
    const digest = createHash(algorithm).update(payload).digest("hex");
    const manifest = encoder.encode(tag ? `${algorithm.toUpperCase()} (/data) = ${digest}\n` : `${digest}  /data\n`);
    await writeFuseFile(fs, "/data", payload);
    await writeFuseFile(fs, "/manifest", manifest);
    const total = manifest.length + payload.length;
    const exact = await run(definitions(total), `${algorithm}sum`, ["-c", "/manifest"], toByteSource(""), fs);
    assert.equal(exact.exitCode, 0, exact.stderr);
    assert.equal(exact.stdout.toString(), "/data: OK\n");
    const overflow = await run(definitions(total - 1), `${algorithm}sum`, ["-c", "/manifest"], toByteSource(""), fs);
    assert.equal(overflow.exitCode, 1);
    assert.match(overflow.stderr, /EFBIG/);
  });

  test(`${algorithm}: checksum budget failure closes paused manifests without pulling or opening later inputs`, async () => {
    const fs = createMemoryFuseFileSystem();
    const payload = encoder.encode("data");
    const entry = encoder.encode(`${algorithm.toUpperCase()} (/data) = ${createHash(algorithm).update(payload).digest("hex")}\n`);
    let closed = false;
    let resumed = false;
    const opened: string[] = [];
    await writeFuseFile(fs, "/data", payload);
    await writeFuseFile(fs, "/manifest", new Uint8Array([...entry, ...entry]));
    const core = fs;
    const manifest = await core.lookup(core.root, encoder.encode("manifest"));
    const lookup = core.lookup.bind(core);
    core.lookup = (parent, name, options) => { opened.push(`/${new TextDecoder().decode(name)}`); return lookup(parent, name, options); };
    const read = core.read.bind(core);
    core.read = (ino, handle, offset, size, options) => {
      if (ino === manifest.ino) {
        if (offset > 0n) resumed = true;
        size = Math.min(size, entry.length);
      }
      return read(ino, handle, offset, size, options);
    };
    const release = core.release.bind(core);
    core.release = async (ino, handle) => {
      if (ino === manifest.ino) closed = true;
      await release(ino, handle);
    };
    core.fileInfo = async () => ({ seekable: false });
    const result = await run(definitions(entry.length + payload.length - 1), `${algorithm}sum`, ["-c", "/manifest", "/never"], toByteSource(""), fs);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EFBIG/);
    assert.deepEqual(opened, ["/manifest", "/data"]);
    assert.equal(resumed, false);
    assert.equal(closed, true);
    await core.forget(manifest.ino, 1);
  });
}

test("input limits are validated eagerly through direct, family, and aggregate factories", () => {
  for (const maxInputBytes of [-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createEncodingCommands({ limits: { maxInputBytes } }), RangeError);
    assert.throws(() => createChecksumCommands({ limits: { maxInputBytes } }), RangeError);
    assert.throws(() => createByteCommands({ encoding: { limits: { maxInputBytes } } }), RangeError);
    assert.throws(() => createAgentCommands({ bytes: { checksums: { limits: { maxInputBytes } } } }), RangeError);
  }
});

test("family and aggregate options route independently without limiting compression or later invocations", async () => {
  const options = { encoding: { limits: { maxInputBytes: 2 } }, checksums: { limits: { maxInputBytes: 4 } } };
  for (const route of ["factory", "plugin", "aggregate factory", "aggregate plugin"]) {
    const fs = createMemoryFuseFileSystem();
    const commands = route === "factory" ? createByteCommands(options) : route === "aggregate factory" ? createAgentCommands({ bytes: options }) : [];
    const shell = new Shell({ fs: fs, commands: new CommandRegistry(commands), limits: { maxInputBytes: 4 } });
    if (route === "plugin") shell.use(byteCommands(options));
    if (route === "aggregate plugin") shell.use(agentCommands({ bytes: options }));
    try {
      // Command-family limits remain independent within the shared Shell ceiling.
      assert.equal((await shell.exec("base64", { stdin: toByteSource("abc") })).exitCode, 1, route);
      for (let index = 0; index < 2; index++) assert.equal((await shell.exec("sha256sum", { stdin: toByteSource("abcd") })).exitCode, 0, route);
      assert.equal((await shell.exec("gzip -c", { stdin: toByteSource("abc") })).exitCode, 0, route);
      await writeFuseFile(fs, "/data", encoder.encode("abcd"));
      const redirected = await shell.exec("sha256sum < /data");
      assert.equal(redirected.exitCode, 0, route);
    } finally { await shell.dispose(); }
  }
});

test("caller cancellation outranks input-budget failure during source finalization", async () => {
  const controller = new AbortController();
  let closed = false;
  const source = (async function* () {
    try { yield new Uint8Array(2); }
    finally { closed = true; controller.abort(0); }
  })();
  await assert.rejects(run(definitions(1), "sha256sum", [], source, createMemoryFuseFileSystem(), controller.signal), error => Object.is(error, 0));
  assert.equal(closed, true);
});
