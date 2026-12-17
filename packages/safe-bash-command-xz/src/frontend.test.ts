import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";

// Recorded XZ Utils 5.8.3 output uses -T1 to match the serial codec.
const plain = Buffer.from("hello\n");

test("environment options affect all aliases and CLI arguments take precedence", async () => {
  const env = { XZ_DEFAULTS: "-1 --check=crc32 ignored", XZ_OPT: "-3" };
  const expected = await run("xz", ["-3c", "--check=crc32"], chunks(plain));
  const actual = await run("xz", ["-c"], chunks(plain), { env });
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.stdout, expected.stdout);
  const override = await run("xz", ["-0c"], chunks(plain), { env });
  assert.deepEqual(override.stdout, (await run("xz", ["-0c", "--check=crc32"], chunks(plain))).stdout);
  for (const command of ["unxz", "xzcat", "lzma", "unlzma", "lzcat"]) {
    const encoded = await run(command, ["--compress", "-c"], chunks(plain), { env: { XZ_OPT: "-0" } });
    const direct = await run(command, ["--compress", "-0c"], chunks(plain));
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.deepEqual(encoded.stdout, direct.stdout);
  }
});

test("information modes exit without reading input and report compiled liblzma", async () => {
  const stdin = { async *[Symbol.asyncIterator]() { throw new Error("must not read stdin"); yield plain; } };
  for (const flag of ["--help", "-H", "--long-help", "--filters-help", "-V", "--version", "--info-memory"]) {
    const result = await run("xz", [flag], stdin);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.length > 0);
  }
  assert.equal((await run("xz", ["--robot", "--version"])).stdout.toString(), "XZ_VERSION=50080032\nLIBLZMA_VERSION=50080032\n");
  assert.equal((await run("xz", ["--robot", "--memlimit=16MiB", "--info-memory"])).stdout.toString(), "0\t16777216\t16777216\t0\t0\t1\n");
  const help = (await run("xz", ["--long-help"])).stdout.toString();
  for (const option of ["--files0", "XZ_DEFAULTS", "--block-list", "--check", "--memlimit-compress", "--format", "--suffix", "--filters-help"]) assert.ok(help.includes(option), option);
});

test("filename lists support newline/NUL delimiters, stdin, and literal dash names", async () => {
  const { fs } = await run("xz", ["--help"]);
  for (const name of ["first", "second", "-", "with\nnewline"]) await writeFuseFile(fs, "/" + name, plain);
  await writeFuseFile(fs, "/names", Buffer.from("second\n\n-\n"));
  const listed = await run("xz", ["-kc", "first", "--files=names"], chunks(), { fs });
  assert.equal(listed.exitCode, 0, listed.stderr);
  const decoded = await run("xz", ["-dc"], chunks(listed.stdout));
  assert.deepEqual(decoded.stdout, Buffer.concat([plain, plain, plain]));
  const nul = await run("xz", ["-k", "--files0"], chunks(Buffer.from("with\n"), Buffer.from("newline\0")), { fs });
  assert.equal(nul.exitCode, 0, nul.stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/with\nnewline")), plain);
  assert.ok((await readFuseFile(fs, "/with\nnewline.xz")).length > 0);
  const empty = await run("xz", ["--files"], chunks(), { fs });
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout.length, 0);
});

test("malformed filename lists fail after complete entries and preserve unfinished entries", async () => {
  const { fs } = await run("xz", ["--help"]);
  await writeFuseFile(fs, "/good", plain);
  await writeFuseFile(fs, "/unfinished", plain);
  const result = await run("xz", ["-kc", "--files"], chunks(Buffer.from("good\nunfinished")), { fs });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unexpected end of input"));
  assert.deepEqual((await run("xz", ["-dc"], chunks(result.stdout))).stdout, plain);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/unfinished")), plain);
  const invalid = await run("xz", ["--files"], chunks(Buffer.from("bad\0name\n")), { fs });
  assert.equal(invalid.exitCode, 1);
  assert.ok(invalid.stderr.includes("Null character"));
});

test("filename lists share the host input budget and cannot also use stdin as data", async () => {
  const failure = new Error("input exceeded");
  await assert.rejects(run("xz", ["--files"], chunks(Buffer.from("name\n")), {
    inputBudget: { maxBytes: 2, check(total) { if (total > 2) throw failure; } },
  }), error => error === failure);
  const conflict = await run("xz", ["--files", "-"], chunks(Buffer.from("name\n")));
  assert.notEqual(conflict.exitCode, 0);
  assert.equal(conflict.stdout.length, 0);
});

test("verbose encoding and decoding report actual sizes without changing output", async () => {
  const plainResult = await run("xz", ["-c"], chunks(plain));
  const result = await run("xz", ["-vc"], chunks(plain));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout, plainResult.stdout);
  assert.equal(result.stderr, "(stdin): 64 B / 6 B > 9.999\n");
  const debug = await run("xz", ["-vvc"], chunks(plain));
  assert.equal(debug.exitCode, 0, debug.stderr);
  assert.ok(debug.stderr.includes("--lzma2=dict=8MiB,lc=3,lp=0,pb=2,mode=normal,nice=64,mf=bt4,depth=0"));
  assert.ok(debug.stderr.includes("94 MiB"));
  const decoded = await run("xz", ["-dvc"], chunks(result.stdout));
  assert.equal(decoded.stderr, result.stderr);
  assert.deepEqual(decoded.stdout, plain);
  assert.equal((await run("xz", ["-vqc"], chunks(plain))).stderr, "");
});

test("verbose named-file output keeps the supplied name and normal file lifecycle", async () => {
  const { fs } = await run("xz", ["--help"]);
  await writeFuseFile(fs, "/payload", plain);
  const result = await run("xz", ["-v", "payload"], chunks(), { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "payload: 64 B / 6 B > 9.999\n");
  assert.equal(result.stdout.length, 0);
  await assert.rejects(readFuseFile(fs, "/payload"), { code: "ENOENT" });
  assert.equal((await readFuseFile(fs, "/payload.xz")).length, 64);
});

test("VFS filename-list bytes and payload bytes share one budget", async () => {
  const { fs } = await run("xz", ["--help"]);
  await writeFuseFile(fs, "/names", Buffer.from("payload\n"));
  await writeFuseFile(fs, "/payload", plain);
  let total = 0;
  const result = await run("xz", ["-kc", "--files=names"], chunks(), {
    fs, inputBudget: { maxBytes: 14, check(bytes) { total = bytes; assert.ok(bytes <= 14); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(total, 14);
  const failure = new Error("list budget");
  await assert.rejects(run("xz", ["--files=names"], chunks(), {
    fs, inputBudget: { maxBytes: 2, check(bytes) { if (bytes > 2) throw failure; } },
  }), error => error === failure);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/payload")), plain);
});

test("legacy aliases accept an environment format override and custom verbose filters", async () => {
  const override = await run("lzma", ["-c"], chunks(plain), { env: { XZ_OPT: "--format=xz" } });
  assert.deepEqual(override.stdout, (await run("xz", ["-c"], chunks(plain))).stdout);
  const debug = await run("xz", ["-vvc", "--delta=dist=2", "--lzma2=dict=1MiB"], chunks(plain));
  assert.equal(debug.exitCode, 0, debug.stderr);
  assert.ok(debug.stderr.includes("--delta=dist=2 --lzma2=dict=1MiB"));
  assert.deepEqual((await run("xz", ["-dc"], chunks(debug.stdout))).stdout, plain);
});
