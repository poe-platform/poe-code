import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createGpgCommand} from "./index.js";
import fixtures from "../tests/digests.json" with {type: "json"};

// Recorded with GnuPG 2.4.4; reference tools never run in the test suite.
for (const row of fixtures) test(`digest: ${row.args.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, value] of Object.entries(row.files)) {
    await writeFuseFile(fs, "/" + name, Buffer.from(typeof value === "string" ? value : value.text.repeat(value.repeat)));
  }
  const before = await readFuseDirectory(fs, "/");
  let stdout = "", stderr = "";
  const result = await createGpgCommand().execute({args: row.args, fs, cwd: "/", env: {GNUPGHOME: "/unavailable"},
    signal: new AbortController().signal,
    stdin: (async function* () {for (const byte of Buffer.from(row.stdin)) yield Uint8Array.of(byte);})(),
    stdout: {async write(bytes: Uint8Array) {stdout += Buffer.from(bytes).toString();}},
    stderr: {async write(bytes: Uint8Array) {stderr += Buffer.from(bytes).toString();}},
  } as unknown as CommandContext);
  assert.deepEqual({exitCode: result.exitCode, stdout, stderr}, {exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr});
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
});

test("digest stdin never accesses configuration, passphrases or a keyring", async t => {
  const fs = createMemoryFuseFileSystem();
  t.mock.method(fs, "lookup", () => {throw new Error("unexpected filesystem access");});
  let stdout = "";
  const result = await createGpgCommand().execute({
    args: ["--no-options", "--homedir", "/keys", "--passphrase-file", "/secret", "--print-md", "SHA256"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {yield Buffer.from("abc");})(),
    stdout: {async write(bytes: Uint8Array) {stdout += Buffer.from(bytes).toString();}},
    stderr: {async write() {assert.fail("unexpected diagnostic");}},
  } as unknown as CommandContext);
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, fixtures.find(row => row.args.at(-1) === "SHA256")!.stdout);
});

test("digest input budgets stop and close a streaming source", async () => {
  let reads = 0, closed = false, stdout = "", stderr = "";
  const result = await createGpgCommand({maxBufferedBytes: 8}).execute({
    args: ["--print-md", "SHA256"], fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {try {while (true) {reads++; yield new Uint8Array(4);}} finally {closed = true;}})(),
    stdout: {async write(bytes: Uint8Array) {stdout += Buffer.from(bytes).toString();}},
    stderr: {async write(bytes: Uint8Array) {stderr += Buffer.from(bytes).toString();}},
  } as unknown as CommandContext);
  assert.equal(result.exitCode, 2);
  assert.equal(stdout, "");
  assert.equal(stderr, "gpg: input exceeds maximum buffered size of 8 bytes\n");
  assert.equal(reads, 3);
  assert.equal(closed, true);
});

test("digest hashing yields to cancellation and closes stdin", async () => {
  const controller = new AbortController();
  let closed = false;
  const timer = setTimeout(() => controller.abort(new Error("stop digest")), 0);
  try {
    await assert.rejects(async () => createGpgCommand().execute({
      args: ["--print-md", "SHA256"], fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {try {while (true) yield new Uint8Array(65536);} finally {closed = true;}})(),
      stdout: {async write() {assert.fail("unexpected digest");}}, stderr: {async write() {assert.fail("unexpected diagnostic");}},
    } as unknown as CommandContext), {message: "stop digest"});
    assert.equal(closed, true);
  } finally {clearTimeout(timer);}
});
