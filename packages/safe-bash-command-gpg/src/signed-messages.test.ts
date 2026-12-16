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
