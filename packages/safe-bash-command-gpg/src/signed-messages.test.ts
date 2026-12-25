import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, type FuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createGpgCommand} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
async function run(fs: FuseFileSystem, args: string[], input = new Uint8Array(), limit = Infinity) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createGpgCommand({maxBufferedBytes: limit}).execute({
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield input; })(),
    stdout: {async write(bytes: Uint8Array) { stdout.push(bytes.slice()); }},
    stderr: {async write(bytes: Uint8Array) { stderr.push(bytes.slice()); }},
  } as unknown as CommandContext);
  return {...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString()};
}

for (const flag of ["--sign", "-s", "--clearsign", "--clear-sign"]) {
  test(`${flag} requires a secret key instead of succeeding with a banner`, async () => {
    const result = await run(createMemoryFuseFileSystem(), [flag], encode("message"));
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /No secret key/);
  });
}

for (const flags of [["--sign"], ["-s", "--armor"], ["--sign", "--textmode"], ["--clearsign"]]) {
  test(`${flags.join(" ")} produces a self-contained verifiable message`, async () => {
    const fs = createMemoryFuseFileSystem();
    assert.equal((await run(fs, ["--quick-generate-key", "Alice"])).exitCode, 0);
    const signed = await run(fs, [...flags, "--status-fd=2"], encode("hello\n- dash\nlast line"));
    assert.equal(signed.exitCode, 0, signed.stderr);
    assert.match(signed.stderr, /SIG_CREATED [SC] 22 8 0[01]/);
    const verified = await run(fs, ["--verify", "--status-fd=2"], signed.stdout);
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.match(verified.stderr, /GOODSIG/);
    assert.equal(verified.stdout.length, 0);
    const unknown = await run(createMemoryFuseFileSystem(), ["--verify"], signed.stdout);
    assert.notEqual(unknown.exitCode, 0);
    assert.doesNotMatch(unknown.stderr, /Good signature/);
  });
}

test("text-mode detached signatures normalize line endings but still authenticate whitespace", async () => {
  const fs = createMemoryFuseFileSystem();
  await run(fs, ["--quick-generate-key", "Alice"]);
  const signed = await run(fs, ["--detach-sign", "--textmode", "--status-fd=2"], encode("hello\nworld\n"));
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.match(signed.stderr, /SIG_CREATED D 22 8 01/);
  await writeFuseFile(fs, "/signature", signed.stdout);
  const good = await run(fs, ["--verify", "/signature", "-"], encode("hello\r\nworld\r\n"));
  assert.equal(good.exitCode, 0, good.stderr);
  assert.equal((await run(fs, ["--verify", "/signature", "-"], encode("hello \nworld\n"))).exitCode, 1);
});

test("cleartext signatures dash-escape and ignore trailing spaces without accepting altered text", async () => {
  const fs = createMemoryFuseFileSystem();
  await run(fs, ["--quick-generate-key", "Alice"]);
  const signed = await run(fs, ["--clearsign"], encode("- first  \nlast\t\n"));
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.ok(signed.stdout.toString().includes("\n- - first  \n"));
  const edited = encode(signed.stdout.toString().replace("first  ", "first\t"));
  assert.equal((await run(fs, ["--verify"], edited)).exitCode, 0);
  const bad = await run(fs, ["--verify", "--status-fd=2"], encode(signed.stdout.toString().replace("first", "other")));
  assert.equal(bad.exitCode, 1);
  assert.doesNotMatch(bad.stderr, /GOODSIG/);
});

test("attached signing preserves overwrite protection, input limits and detached signing", async () => {
  const fs = createMemoryFuseFileSystem();
  await run(fs, ["--quick-generate-key", "Alice"]);
  await writeFuseFile(fs, "/report", encode("hello"));
  const signed = await run(fs, ["--sign", "/report"]);
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.equal(signed.stdout.length, 0);
  const original = await readFuseFile(fs, "/report.gpg");
  assert.equal((await run(fs, ["--sign", "/report"])).exitCode, 2);
  assert.deepEqual(await readFuseFile(fs, "/report.gpg"), original);
  assert.equal((await run(fs, ["--yes", "--sign", "/report"], undefined, 4)).exitCode, 2);
  assert.deepEqual(await readFuseFile(fs, "/report.gpg"), original);
  assert.equal((await run(fs, ["--verify", "/report.gpg"])).exitCode, 0);
  assert.equal((await run(fs, ["--detach-sign", "/report"])).exitCode, 0);
  assert.equal((await run(fs, ["--verify", "/report.sig", "/report"])).exitCode, 0);
});

const reference = JSON.parse(readFileSync(new URL("../tests/signed-messages.json", import.meta.url), "utf8")) as {
  public: string; payload: string; cases: {name: string; message: string; exitCode: number}[];
};
for (const row of reference.cases) test(`verifies recorded GnuPG ${row.name} messages`, async () => {
  const fs = createMemoryFuseFileSystem();
  const imported = await run(fs, ["--import"], Buffer.from(reference.public, "hex"));
  assert.equal(imported.exitCode, 0, imported.stderr);
  await writeFuseFile(fs, "/message", Buffer.from(row.message, "hex"));
  const args = ["--verify", "--status-fd=2", "/message"];
  if (row.name === "detached-text") args.push("-");
  const result = await run(fs, args, Buffer.from(reference.payload, "hex"));
  assert.equal(result.exitCode, row.exitCode, result.stderr);
  assert.match(result.stderr, /GOODSIG/);
  assert.equal(result.stdout.length, 0);
});

test("cleartext armor deliberately rejects the SIGOATURE footer accepted by GnuPG 2.4.4", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/public", Buffer.from(reference.public, "hex"));
  const imported = await run(fs, ["--batch", "--import", "/public"]);
  assert.equal(imported.exitCode, 0, imported.stderr);
  const message = Buffer.from(reference.cases.find(row => row.name === "cleartext")!.message, "hex").toString();
  const malformed = message.replace("-----END PGP SIGNATURE-----", "-----END PGP SIGOATURE-----");
  assert.notEqual(malformed, message);

  // Recorded with GnuPG 2.4.4 / libgcrypt 1.10.3 in an isolated fixture keyring:
  // both the valid message and footer-only typo exit 0 with these status records.
  // Replacing hello with jello exits 1 with BADSIG. No native gpg runs in tests.
  const signer = "AA8E8ABA2CC245FA Signed Message Reference <signature@example.test>";
  const goodStatus = `[GNUPG:] GOODSIG ${signer}\n`
    + "[GNUPG:] VALIDSIG 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA 2026-12-16 1797415394 0 4 0 22 10 01 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA\n";
  for (const [text, exitCode, status] of [
    [malformed, 2, ""],
    [message, 0, goodStatus],
    [message.replace("hello", "jello"), 1, `[GNUPG:] BADSIG ${signer}\n`],
  ] as const) {
    await writeFuseFile(fs, "/signature", encode(text));
    const result = await run(fs, ["--batch", "--status-fd=1", "--verify", "/signature"]);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout.toString(), status);
    if (text === malformed) assert.equal(result.stderr, "gpg: incomplete cleartext signature\n");
  }
});

test("compressed messages reject malformed trailing packets before signature classification", async () => {
  const {deflateRawSync, inflateRawSync} = await import("node:zlib");
  const message = Buffer.from(reference.cases.find(row => row.name === "zip")!.message, "hex");
  const malformed = Buffer.from(message);
  assert.equal(malformed[146], 0xc7);
  malformed[146] ^= 1;
  // The old-format ZIP packet has a two-byte header and consumes the input.
  const packets = inflateRawSync(message.subarray(2));
  assert.equal(packets.length, 163);
  assert.equal(inflateRawSync(malformed.subarray(2)).length, 386);
  const tampered = Buffer.from(packets);
  const offset = tampered.indexOf("hello");
  assert.notEqual(offset, -1);
  tampered[offset] = "j".charCodeAt(0);
  const alteredPayload = Buffer.concat([message.subarray(0, 2), deflateRawSync(tampered)]);

  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/public", Buffer.from(reference.public, "hex"));
  const imported = await run(fs, ["--batch", "--import", "/public"]);
  assert.equal(imported.exitCode, 0, imported.stderr);
  // Recorded GnuPG 2.4.4 / libgcrypt 1.10.3 reports BADSIG/1 for this
  // one-byte DEFLATE mutation. We deliberately reject its packet envelope
  // with exit 2 before classifying the signature. No native gpg runs here.
  const signer = "AA8E8ABA2CC245FA Signed Message Reference <signature@example.test>";
  for (const [bytes, exitCode, status] of [
    [malformed, 2, ""],
    [message, 0, `[GNUPG:] GOODSIG ${signer}\n`
      + "[GNUPG:] VALIDSIG 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA 2026-12-16 1797415394 0 4 0 22 10 00 8573DF3645EEAFFB1866E0BEAA8E8ABA2CC245FA\n"],
    [alteredPayload, 1, `[GNUPG:] BADSIG ${signer}\n`],
  ] as const) {
    await writeFuseFile(fs, "/signature", bytes);
    const result = await run(fs, ["--batch", "--status-fd=1", "--verify", "/signature"]);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout.toString(), status);
    if (bytes === malformed) assert.equal(result.stderr, "gpg: invalid or unsupported signed message\n");
  }
});

test("attached text packets store canonical CRLF bytes for native verifiers", async () => {
  const fs = createMemoryFuseFileSystem();
  await run(fs, ["--quick-generate-key", "Alice"]);
  const signed = await run(fs, ["--sign", "-t"], encode("one\ntwo\r\n"));
  assert.equal(signed.exitCode, 0, signed.stderr);
  assert.ok(signed.stdout.includes(Buffer.from("one\r\ntwo\r\n")));
});

test("attached messages reject tampering, truncation, extra packets and separate payloads", async () => {
  const fs = createMemoryFuseFileSystem();
  await run(fs, ["--quick-generate-key", "Alice"]);
  const signed = await run(fs, ["--sign"], encode("original payload"));
  assert.equal(signed.exitCode, 0, signed.stderr);
  const tampered = Buffer.from(signed.stdout);
  const offset = tampered.indexOf("original payload");
  assert.notEqual(offset, -1);
  tampered[offset] = 120;
  assert.equal((await run(fs, ["--verify"], tampered)).exitCode, 1);
  for (const bytes of [signed.stdout.subarray(0, 12), signed.stdout.subarray(0, -1), Buffer.concat([signed.stdout, Buffer.from([0])])]) {
    const result = await run(fs, ["--verify", "--status-fd=2"], bytes);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.doesNotMatch(result.stderr, /GOODSIG/);
    assert.equal(result.stdout.length, 0);
  }
  await writeFuseFile(fs, "/signed", signed.stdout);
  assert.equal((await run(fs, ["--verify", "/signed", "-"], encode("replacement"))).exitCode, 2);
});

test("cleartext verification requires a text signature and complete framing", async () => {
  const fs = createMemoryFuseFileSystem();
  await run(fs, ["--quick-generate-key", "Alice"]);
  const detached = await run(fs, ["--armor", "--detach-sign"], encode("message"));
  const forged = encode(`-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\nmessage\n${detached.stdout}`);
  assert.equal((await run(fs, ["--verify"], forged)).exitCode, 1);
  const incomplete = await run(fs, ["--verify"], encode("-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA256\n\nmessage\n"));
  assert.equal(incomplete.exitCode, 2);
  for (const payload of ["", "\n\n", "-\r\nraw\rline\n", "last line"]) {
    const signed = await run(fs, ["--clear-sign"], encode(payload));
    assert.equal(signed.exitCode, 0, signed.stderr);
    const result = await run(fs, ["--verify"], signed.stdout);
    assert.equal(result.exitCode, 0, result.stderr);
    const truncated = signed.stdout.subarray(0, signed.stdout.indexOf("-----END PGP SIGNATURE-----"));
    assert.equal((await run(fs, ["--verify"], truncated)).exitCode, 2);
  }
});

test("compressed attached messages stay within the buffer limit", async () => {
  const {deflateRawSync} = await import("node:zlib");
  const compressed = deflateRawSync(Buffer.alloc(65536));
  const body = Buffer.concat([Buffer.from([1]), compressed]);
  assert.ok(body.length < 192);
  const message = Buffer.concat([Buffer.from([0xc8, body.length]), body]);
  const result = await run(createMemoryFuseFileSystem(), ["--verify"], message, 512);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout.length, 0);
  assert.doesNotMatch(result.stderr, /GOODSIG/);
});
