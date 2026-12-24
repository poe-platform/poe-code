import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand, type OpensslCommandsOptions} from "./index.js";
import cases from "./digest-options.json" with {type: "json"};

async function run(args: string[], input: string | Uint8Array = "", options: OpensslCommandsOptions = {}, fs = createMemoryFuseFileSystem()) {
  const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
  let consumed = false;
  const result = await createOpensslCommand(options).execute({
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { consumed = true; yield typeof input === "string" ? new TextEncoder().encode(input) : input; })(),
    stdout: {async write(bytes: Uint8Array) {chunks.push(bytes.slice());}},
    stderr: {async write(bytes: Uint8Array) {errors.push(bytes.slice());}},
  } as unknown as CommandContext);
  return {exitCode: result.exitCode, stdout: Buffer.concat(chunks).toString(), stderr: Buffer.concat(errors).toString(), consumed};
}

test("RIPEMD160 preserves binary stdin and recorded OpenSSL digest formatting", async () => {
  const input = new Uint8Array([97, 98, 99, 0, 255, 10]);
  const expected = "8f1864306de8f4c0162dc032ffccee15254e9123";
  for (const [args, stdout] of [
    [["dgst", "-ripemd160"], `RIPEMD-160(stdin)= ${expected}\n`],
    [["dgst", "-ripemd160", "-r"], `${expected} *stdin\n`],
    [["ripemd160", "-binary", "-hex"], `RIPEMD-160(stdin)= ${expected}\n`],
  ] as const) {
    const result = await run([...args], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
  const fs = createMemoryFuseFileSystem();
  const result = await run(["dgst", "-ripemd160", "-binary", "-out", "/digest"], input, {}, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/digest"), new Uint8Array(Buffer.from(expected, "hex")));
});

// Recorded with OpenSSL 3.0.13. The same digest renderer handles every algorithm.
for (const {args, input, stdout} of cases) {
  test(`recorded OpenSSL: ${args.join(" ")}`, async () => {
    const result = await run(args, input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  });
}

test("digest aliases, binary output, file labels and HMAC agree", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("abc"));
  const result = await run(["sha224", "-binary", "-out", "/digest", "/input"], "", {}, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/digest")).toString("hex"), "23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7");
  const mac = await run(["dgst", "-sha3-256", "-mac", "HMAC", "-macopt", "key:secret", "/input"], "", {}, fs);
  assert.equal(mac.exitCode, 0, mac.stderr);
  assert.equal(mac.stdout, "HMAC-SHA3-256(/input)= 7d3e435793ec9a27591d8f71cd29fae97161bebfccb46b83153a953cc406e5ee\n");
});

test("passwd reads virtual files and renders tables in both directions", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/passwords", new TextEncoder().encode("password\n\n"));
  const result = await run(["passwd", "-1", "-salt", "salt", "-table", "-reverse", "-in", "/passwords"], "unused", {}, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.consumed, false);
  assert.equal(result.stdout, "$1$salt$qJH7.N4xYta3aEG/dfqo/0\tpassword\n$1$salt$UsdFqFVB.FsuinRDK5eE..\t\n");
  const empty = await run(["passwd", "-stdin"]);
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "");
});

test("digest option failures preserve output and reject excessive work before input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  for (const args of [
    ["-shake128", "-xoflen", "9999999999"], ["-sha256", "-xoflen", "7"],
    ["-shake128", "-xoflen", "-1"], ["-macopt", "key:secret"],
    ["-mac", "HMAC", "-macopt", "hexkey:xyz"],
    ["-mac", "HMAC", "-macopt", "unknown:value"],
    ["-mac", "CMAC", "-macopt", "cipher:AES-128-CBC", "-macopt", "key:short"],
    ["-shake128", "-hmac", "secret"], ["-bogus"],
  ]) {
    const result = await run(["dgst", ...args, "-out", "/output"], "abc", {maxBufferedBytes: 128}, fs);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.equal(result.consumed, false, args.join(" "));
    assert.notEqual(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "keep");
  }
});

test("subcommand help lists accepted options without reading stdin", async () => {
  for (const sub of ["dgst", "sha224", "passwd", "rand", "base64", "enc", "genpkey", "pkeyutl", "x509", "version"]) {
    const result = await run([sub, "-help"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.consumed, false);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Usage:/);
    assert.ok(result.stderr.includes(sub));
  }
  const unknown = await run(["passwd", "-bogus"]);
  assert.equal(unknown.exitCode, 1);
  assert.match(unknown.stderr, /unknown option: -bogus/);
  assert.match(unknown.stderr, /passwd -help/);
});
