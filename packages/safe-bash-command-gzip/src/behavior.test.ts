import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { constants, gunzipSync, gzipSync } from "node:zlib";
import { toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { binary, chunks, emptyMember, helloMember, run } from "./test-helpers.js";


test("gzip quiet suppresses warnings but preserves errors even when repeated", async () => {
  for (const command of ["gzip", "gunzip", "zcat"]) {
    for (const flags of [["-q"], ["--quiet"], ["-qq"], ["--silent"], ["--silent", "--silent"]]) {
      const warning = await run(command, [...flags, "-dc"], chunks(Buffer.concat([helloMember, Buffer.from("garbage")])));
      assert.equal(warning.exitCode, 2);
      assert.equal(warning.stderr, "");
      assert.deepEqual(warning.stdout, gunzipSync(helloMember));
      const error = await run(command, [...flags, "-dc"], chunks(Buffer.from("plain")));
      assert.equal(error.exitCode, 1);
      assert.notEqual(error.stderr, "");
      const missing = await run(command, [...flags, "-dc", "missing"]);
      assert.equal(missing.exitCode, 1);
      assert.notEqual(missing.stderr, "");
    }
  }
});

test("gzip levels preserve native headers and deflate options", async () => {
  for (let level = 1; level <= 9; level++) {
    const result = await run("gzip", [`-${level}`], chunks(binary));
    const expected = gzipSync(binary, { level });
    expected[9] = 255;
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, expected);
  }
});

test("registers gzip, gunzip and zcat with binary round trips", async () => {
  const encoded = await run("gzip", [], chunks(binary));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.deepEqual(gunzipSync(encoded.stdout), Buffer.from(binary));
  for (const command of ["gunzip", "zcat"]) {
    const result = await run(command, [], chunks(encoded.stdout));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, Buffer.from(binary));
  }
});

for (const [name, bytes] of [["empty", new Uint8Array()], ["sliced", binary.subarray(17, 231)], ["huge", new Uint8Array(5 * 1024 * 1024).fill(241)]] as const) {
  test(`compresses ${name} input with empty chunk boundaries`, async () => {
    const result = await run("gzip", ["-c"], chunks(new Uint8Array(), bytes, new Uint8Array()));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(gunzipSync(result.stdout), Buffer.from(bytes));
  });
}

test("static empty and hello fixtures decode without any reference executable", async () => {
  assert.equal((await run("gunzip", [], chunks(emptyMember))).stdout.length, 0);
  const result = await run("zcat", [], chunks(helloMember));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.toString(), "hello\n");
});

for (const flag of ["-dc", "-t", "-fdc"]) {
  test(`historical gzip magic decodes and validates trailers with ${flag}`, async () => {
    const member = gzipSync(binary);
    member[1] = 0x9e;
    for (const bytes of [member, Buffer.concat([helloMember, member, helloMember])]) {
      const result = await run("gzip", [flag], chunks(...Array.from(bytes, byte => Uint8Array.of(byte))));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout, flag === "-t" ? Buffer.alloc(0) : bytes === member
        ? Buffer.from(binary) : Buffer.concat([Buffer.from("hello\n"), binary, Buffer.from("hello\n")]));
    }
    for (const [offset, message] of [[8, "incorrect data check (CRC)"], [4, "incorrect length check"]] as const) {
      const corrupt = Buffer.from(member);
      corrupt[corrupt.length - offset]! ^= 1;
      const result = await run("gzip", [flag], chunks(corrupt));
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(message), result.stderr);
    }
  });
}

for (const [name, hex] of [
  ["historical magic with CRC", "1f9e08020000000000039970"],
  ["empty filename", "1f8b080800000000000300"],
  ["empty comment", "1f8b081000000000000300"],
  ["both empty", "1f8b08180000000000030000"],
  ["filename with CRC", "1f8b080a0000000000036e616d6500435c"],
  ["comment with CRC", "1f8b08120000000000036e6f7465008d28"],
  ["both with CRC", "1f8b081a0000000000036e616d65006e6f746500c78b"],
  ["empty filename and comment with CRC", "1f8b081a000000000003006e6f746500f4f1"],
  ["filename and empty comment with CRC", "1f8b081a0000000000036e616d6500002196"],
  ["both empty with CRC", "1f8b081a00000000000300007b30"],
] as const) {
  test(`Group E gzip optional header: ${name}`, async () => {
    const bytes = Buffer.concat([Buffer.from(hex, "hex"), helloMember.subarray(10), helloMember]);
    for (const source of [chunks(bytes), chunks(...Array.from(bytes, byte => Uint8Array.of(byte)))]) {
      const result = await run("gunzip", [], source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString(), "hello\nhello\n");
      assert.equal(result.stderr, "");
    }
    if (bytes[3]! & 2) {
      const corrupt = Buffer.from(bytes);
      corrupt[hex.length / 2 - 1]! ^= 1;
      const result = await run("gunzip", [], chunks(corrupt));
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.match(result.stderr, /header crc mismatch/u);
    }
  });
}

for (const [name, hex] of [
  ["empty filename without terminator", "1f8b0808000000000003"],
  ["filename without terminator", "1f8b08080000000000036e616d65"],
  ["empty comment without terminator", "1f8b0810000000000003"],
  ["comment without terminator", "1f8b08100000000000036e6f7465"],
  ["second field without terminator", "1f8b081a0000000000036e616d65006e6f7465"],
] as const) {
  test(`Group E gzip rejects ${name}`, async () => {
    const bytes = Buffer.from(hex, "hex");
    for (const source of [chunks(bytes), chunks(...Array.from(bytes, byte => Uint8Array.of(byte)))]) {
      const result = await run("gunzip", [], source);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.match(result.stderr, /unexpected end of file/u);
    }
  });
}

test("decodes concatenated members at every single-byte boundary", async () => {
  const members = Buffer.concat([emptyMember, helloMember, gzipSync(binary)]);
  const result = await run("gunzip", [], chunks(...Array.from(members, (byte) => Uint8Array.of(byte))));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout, Buffer.concat([Buffer.from("hello\n"), binary]));
});

test("truncated deflate preserves recoverable stdout across chunk boundaries", async () => {
  const payload = Buffer.from("Recoverable gzip output with repeated words and numbers 0123456789.\n".repeat(100));
  const truncated = gzipSync(payload).subarray(0, -12);
  const recovered = gunzipSync(truncated, { finishFlush: constants.Z_SYNC_FLUSH });
  assert.ok(recovered.length > 0 && recovered.length < payload.length);
  assert.deepEqual(recovered, payload.subarray(0, recovered.length));
  for (const prefix of [Buffer.alloc(0), helloMember]) {
    const bytes = Buffer.concat([prefix, truncated]);
    for (const width of [bytes.length, 7, 1]) {
      const parts = Array.from({ length: Math.ceil(bytes.length / width) }, (_, index) => bytes.subarray(index * width, (index + 1) * width));
      const result = await run("gzip", ["-dc"], chunks(...parts));
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /unexpected end of file/u);
      assert.deepEqual(result.stdout, Buffer.concat([prefix.length ? gunzipSync(prefix) : prefix, recovered]));
    }
  }
});

test("truncated deflate never publishes partial file output", async () => {
  const bytes = gzipSync(binary).subarray(0, -12);
  for (const existing of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.gz", bytes);
    if (existing) await writeFuseFile(fs, "/input", Buffer.from("original"));
    const result = await run("gunzip", ["-f", "input.gz"], undefined, { fs: fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.gz")), bytes);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), existing ? ["input", "input.gz"] : ["input.gz"]);
    if (existing) assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "original");
  }
});

for (const [name, bytes] of [
  ["empty compressed input", Buffer.alloc(0)],
  ["one-byte header", helloMember.subarray(0, 1)],
  ["truncated header", helloMember.subarray(0, 9)],
  ["truncated payload", helloMember.subarray(0, 12)],
  ["truncated trailer", helloMember.subarray(0, -1)],
  ["bad CRC", Buffer.from(helloMember).fill(0, helloMember.length - 8, helloMember.length - 4)],
  ["bad length", Buffer.from(helloMember).fill(0, helloMember.length - 4)],
  ["truncated second member", Buffer.concat([helloMember, helloMember.subarray(0, 9)])],
  ["non-gzip bytes", Buffer.from("plain input")],
] as const) {
  test(`rejects ${name}`, async () => {
    const result = await run("gunzip", ["-t"], chunks(bytes));
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.notEqual(result.stderr, "");
  });
}

for (const flag of ["-0", "-x", "--unknown", "--stdout=yes", "--suffix", "-S", "--suffix="]) {
  test(`rejects invalid option ${flag} before mutation`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", binary);
    const result = await run("gzip", ["input", flag], undefined, { fs: fs });
    assert.equal(result.exitCode, 2);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map((entry) => new TextDecoder().decode(entry.name)), ["input"]);
  });
}

for (const flag of ["-1", "-2", "-3", "-4", "-5", "-6", "-7", "-8", "-9", "--fast", "--best"]) {
  test(`accepts compression level ${flag}`, async () => {
    const result = await run("gzip", [flag], chunks(binary));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(gunzipSync(result.stdout), Buffer.from(binary));
  });
}

test("last level flag wins and headers have zero timestamp and no filename", async () => {
  const result = await run("gzip", ["-191", "-n"], chunks(binary));
  const reference = await run("gzip", ["--fast", "--no-name"], chunks(binary));
  assert.deepEqual(result.stdout, reference.stdout);
  assert.equal(result.stdout[3], 0);
  assert.deepEqual(result.stdout.subarray(4, 8), Buffer.alloc(4));
  assert.equal(result.stdout[9], 255);
});

test("file defaults replace input only after success; keep preserves originals", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", binary);
  assert.equal((await run("gzip", ["input"], undefined, { fs: fs })).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/input"), { code: "ENOENT" });
  assert.equal((await run("gunzip", ["--keep", "input.gz"], undefined, { fs: fs })).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input"), binary);
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

test("multiple file stdout produces separate members and preserves inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", binary);
  await writeFuseFile(fs, "/second", Buffer.from("last"));
  const result = await run("gzip", ["--to-stdout", "first", "-", "second"], toByteSource("middle"), { fs: fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(gunzipSync(result.stdout), Buffer.concat([binary, Buffer.from("middlelast")]));
  assert.equal((await readFuseDirectory(fs, "/")).length, 2);
});

for (const [source, destination] of [["file.gz", "file"], ["file.z", "file"], ["file-gz", "file"], ["file_z", "file"], ["file.GZ", "file"], ["archive.tgz", "archive.tar"], ["archive.taz", "archive.tar"]]) {
  test(`suffix ${source} becomes ${destination}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/${source}`, helloMember);
    const result = await run("gunzip", [source!], undefined, { fs: fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, `/${destination}`)).toString(), "hello\n");
  });
}

test("unknown suffix errors for file output but works with stdout/test", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", helloMember);
  assert.equal((await run("gunzip", ["input"], undefined, { fs: fs })).exitCode, 1);
  assert.equal((await run("gzip", ["--decompress", "--stdout", "input"], undefined, { fs: fs })).stdout.toString(), "hello\n");
  assert.equal((await run("gzip", ["--test", "input"], undefined, { fs: fs })).exitCode, 0);
});

test("option terminator permits dash-leading files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/-input", binary);
  assert.equal((await run("gzip", ["-k", "--", "-input"], undefined, { fs: fs })).exitCode, 0);
  assert.deepEqual(gunzipSync(await readFuseFile(fs, "/-input.gz")), Buffer.from(binary));
});

test("force stdout passes non-gzip data through and forced test follows GNU", async () => {
  assert.equal((await run("zcat", ["-f"], toByteSource("plain"))).stdout.toString(), "plain");
  const result = await run("gunzip", ["-ft"], toByteSource("plain"));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 0);
});

test("gzip/gunzip/zcat process valid operands past missing files, resolve foo.gz on decompress, reject empty/slash suffixes, and accept -v/-l", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.txt", Buffer.from("hello\n"));
  await writeFuseFile(fs, "/b.txt", Buffer.from("world\n"));
  const partial = await run("gzip", ["a.txt", "missing.txt", "b.txt"], undefined, { fs: fs });
  assert.equal(partial.exitCode, 1);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a.txt.gz", "b.txt.gz"]);

  const zcatResolved = await run("zcat", ["a.txt"], undefined, { fs: fs });
  assert.equal(zcatResolved.exitCode, 0, zcatResolved.stderr);
  assert.equal(zcatResolved.stdout.toString(), "hello\n");

  for (const args of [["-S", "", "b.txt.gz"], ["-S", "/bad", "b.txt.gz"], ["--suffix=", "b.txt.gz"]]) {
    const badSuffix = await run("gzip", args, undefined, { fs: fs });
    assert.equal(badSuffix.exitCode, 2);
  }

  for (const flag of ["-v", "--verbose", "-l", "--list"]) {
    const ok = await run("gzip", [flag, "-d", "-c", "a.txt.gz"], undefined, { fs: fs });
    assert.equal(ok.exitCode, 0, ok.stderr);
  }

  const trailingForced = await run("gzip", ["-dc", "-f"], toByteSource(Buffer.concat([helloMember, Buffer.from("trailing\n")])));
  assert.equal(trailingForced.exitCode, 0, trailingForced.stderr);
  assert.equal(trailingForced.stdout.toString(), "hello\ntrailing\n");
  assert.equal(trailingForced.stderr, "");
});
