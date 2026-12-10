import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { Shell } from "../../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { createCompressionCommands } from "../../../../src/commands/bytes/compression/index.js";
import { byteCommands } from "../../../../src/commands/bytes/index.js";
import { profiles } from "../../../../src/commands/bytes/compression/options.js";
import { DecodedBudget } from "../../../../src/commands/bytes/compression/stream.js";

test("omitted compression budgets impose no decoded or staged output quota", () => {
  const budget = new DecodedBudget(Infinity);
  budget.admit(256 * 1024 * 1024);
  budget.admit(1);
  assert.equal(budget.exceeded, false);
  assert.doesNotThrow(() => createCompressionCommands());
});

test("every decompressor validation alias shares the host decoded-byte ceiling", async () => {
  for (const profile of profiles) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new Uint8Array(128 * 1024));
    const producer = new Shell({ fs: fs }).use(byteCommands());
    const compressed = await producer.exec(`${profile.names[0]} -c /input`);
    assert.equal(compressed.exitCode, 0, compressed.stderr);
    await producer.dispose();
    // Leave room for operand-qualified stderr while keeping capture smaller than the decoded quota.
    const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 256 } }).use(byteCommands({ compression: { maxDecodedBytes: 1024 } }));
    try {
      for (const name of profile.names) {
        const result = await shell.exec(`${name} -t`, { stdin: compressed.stdoutBytes });
        assert.equal(result.exitCode, 1, name);
        assert.ok(result.stderr.includes("decoded byte limit exceeded"), result.stderr);
        assert.equal(result.stdoutBytes.length, 0);
      }
    } finally { await shell.dispose(); }
  }
});

test("decoded budget covers stdout, passthrough, file staging and cumulative operands", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = gzipSync(new Uint8Array(800));
  await writeFuseFile(fs, "/a.gz", input);
  await writeFuseFile(fs, "/b.gz", input);
  const shell = new Shell({ fs: fs, cwd: "/" }).use(byteCommands({ compression: { maxDecodedBytes: 1024 } }));
  try {
    assert.equal((await shell.exec("gunzip -t a.gz")).exitCode, 0);
    const cumulative = await shell.exec("gunzip -t a.gz b.gz");
    assert.equal(cumulative.exitCode, 1);
    assert.ok(cumulative.stderr.includes("decoded byte limit exceeded"));
    for (const command of ["gunzip -c", "gunzip -tf", "zcat", "gzip -dc"]) {
      const result = await shell.exec(command, { stdin: gzipSync(new Uint8Array(2048)) });
      assert.equal(result.exitCode, 1, command);
      assert.equal(result.stdoutBytes.length, 0);
    }
    const passthrough = await shell.exec("gunzip -cf", { stdin: new Uint8Array(2048).fill(65) });
    assert.equal(passthrough.exitCode, 1);
    assert.ok(passthrough.stdoutBytes.length <= 1024);
    await writeFuseFile(fs, "/large.gz", gzipSync(new Uint8Array(2048)));
    assert.equal((await shell.exec("gunzip large.gz")).exitCode, 1);
    await assert.rejects(statFusePath(fs, "/large"), { code: "ENOENT" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/large.gz")), gzipSync(new Uint8Array(2048)));
    assert.equal((await shell.exec("gunzip -t a.gz")).exitCode, 0);
  } finally { await shell.dispose(); }
});


test("decoded host budgets reject invalid values and accept exact/zero boundaries", async () => {
  for (const maxDecodedBytes of [-Infinity, NaN, -1, 1.5]) {
    assert.throws(() => createCompressionCommands({ maxDecodedBytes }), RangeError);
  }
  for (const maxDecodedBytes of [0, 1024]) {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(byteCommands({ compression: { maxDecodedBytes } }));
    try {
      assert.equal((await shell.exec("gunzip -t", { stdin: gzipSync(new Uint8Array(maxDecodedBytes)) })).exitCode, 0);
      assert.equal((await shell.exec("gunzip -t", { stdin: gzipSync(new Uint8Array(maxDecodedBytes + 1)) })).exitCode, 1);
    } finally { await shell.dispose(); }
  }
});


test("shell input budget covers compression retained reads, cumulative operands, and staging", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array(8).fill(65));
  await writeFuseFile(fs, "/b", new Uint8Array(8).fill(66));
  const producer = new Shell({ fs: fs, cwd: "/" }).use(byteCommands());
  for (const [compressor, suffix] of [["gzip", "gz"], ["zstd", "zst"]]) {
    const encoded = await producer.exec(`${compressor} -c a`);
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    await writeFuseFile(fs, `/a.${suffix}`, encoded.stdoutBytes);
    await writeFuseFile(fs, `/b.${suffix}`, encoded.stdoutBytes);
  }
  await producer.dispose();
  const shell = new Shell({ fs: fs, cwd: "/", limits: { maxInputBytes: 8 } }).use(byteCommands());
  try {
    for (const name of ["gzip", "zstd"]) {
      assert.equal((await shell.exec(`${name} -c a`)).exitCode, 0, name);
      assert.equal((await shell.exec(`${name} -c`, { stdin: new Uint8Array(8) })).exitCode, 0, name);
      await assert.rejects(shell.exec(`${name} -c`, { stdin: new Uint8Array(9) }), { name: "ShellLimitError", limit: "maxInputBytes" });
      await assert.rejects(shell.exec(`${name} -c a b`), { name: "ShellLimitError", limit: "maxInputBytes" });
    }
    for (const [name, suffix] of [["gunzip", "gz"], ["zcat", "gz"], ["unzstd", "zst"], ["zstdcat", "zst"]]) {
      const stdin = await readFuseFile(fs, `/a.${suffix}`);
      assert.equal((await shell.exec(`${name} -c a.${suffix}`, { limits: { maxInputBytes: stdin.length } })).exitCode, 0, name);
      await assert.rejects(shell.exec(`${name} -c a.${suffix} b.${suffix}`, { limits: { maxInputBytes: stdin.length } }), { name: "ShellLimitError", limit: "maxInputBytes" });
      assert.equal((await shell.exec(`${name} -c`, { stdin, limits: { maxInputBytes: stdin.length } })).exitCode, 0, name);
      await assert.rejects(shell.exec(`${name} -c`, { stdin, limits: { maxInputBytes: stdin.length - 1 } }), { name: "ShellLimitError", limit: "maxInputBytes" });
      await assert.rejects(shell.exec(`${name} -c a.${suffix}`), { name: "ShellLimitError", limit: "maxInputBytes" });
    }
    await writeFuseFile(fs, "/large", new Uint8Array(9));
    await assert.rejects(shell.exec("gzip large"), { name: "ShellLimitError", limit: "maxInputBytes" });
    assert.equal((await statFusePath(fs, "/large")).size, 9n);
    await assert.rejects(statFusePath(fs, "/large.gz"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});
