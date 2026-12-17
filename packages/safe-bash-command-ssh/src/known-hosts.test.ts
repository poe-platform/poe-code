import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/runtime-core";
import type {CommandContext} from "safe-bash-contracts";
import {createSshKeygenCommand} from "./index.js";

const fixture: {keys: Record<string, string>; fingerprints: {exitCode: number; stdout: string; stderr: string}} = JSON.parse(readFileSync(new URL("../tests/fixtures/known-hosts.json", import.meta.url), "utf8"));
async function setup(content: string, maxBufferedBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/hosts", new TextEncoder().encode(content));
  const command = createSshKeygenCommand(maxBufferedBytes === undefined ? {} : {maxBufferedBytes});
  return {fs, async run(args: string[], signal = new AbortController().signal) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({args: [...args, "-f", "hosts"], cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(), stdout: {write: async (b: Uint8Array) => {stdout.push(b.slice());}}, stderr: {write: async (b: Uint8Array) => {stderr.push(b.slice());}},
    } as unknown as CommandContext);
    return {...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString()};
  }};
}
const read = async (fs: ReturnType<typeof createMemoryFuseFileSystem>, path: string) => new TextDecoder().decode(await readFuseFile(fs, path));

test("known-host fingerprints include recorded RSA, ECDSA and Ed25519 matches", async () => {
  const content = Object.values(fixture.keys).map(key => `example.test ${key}\n`).join("");
  const {fs, run} = await setup(content);
  assert.deepEqual(await run(["-F", "example.test", "-l"]), fixture.fingerprints);
  assert.deepEqual(await run(["-F", "other.test", "-l"]), {exitCode: 1, stdout: "", stderr: ""});
  assert.equal(await read(fs, "/hosts"), content);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});

test("hashing splits host lists, preserves records and keeps a recoverable original", async () => {
  const original = `# comment\nExample.TEST,192.0.2.1 ${fixture.keys.ed}\n[example.test]:2222 ${fixture.keys.rsa}\n`;
  const {fs, run} = await setup(original);
  assert.deepEqual(await run(["-H"]), {exitCode: 0,
    stdout: "hosts updated.\nOriginal contents retained as hosts.old\n",
    stderr: "WARNING: hosts.old contains unhashed entries\nDelete this file to ensure privacy of hostnames\n"});
  assert.equal(await read(fs, "/hosts.old"), original);
  const content = await read(fs, "/hosts");
  const lines = content.trimEnd().split("\n");
  assert.equal(lines.shift(), "# comment");
  const salts = new Set<string>();
  for (const [i, host] of ["example.test", "192.0.2.1", "[example.test]:2222"].entries()) {
    const [hashed, ...key] = lines[i]!.split(" ");
    const [empty, version, salt, digest] = hashed!.split("|");
    assert.equal(empty, ""); assert.equal(version, "1");
    assert.equal(Buffer.from(salt!, "base64").length, 20);
    assert.equal(digest, createHmac("sha1", Buffer.from(salt!, "base64")).update(host).digest("base64"));
    salts.add(salt!);
    assert.equal(key.join(" "), i === 2 ? fixture.keys.rsa : fixture.keys.ed);
    assert.deepEqual(await run(["-F", host, "-q"]), {exitCode: 0, stdout: lines[i] + "\n", stderr: ""});
  }
  assert.equal(salts.size, 3);
  assert.equal((await run(["-H"])).stderr, "");
  assert.equal(await read(fs, "/hosts"), content);
  assert.equal(await read(fs, "/hosts.old"), content);
  assert.equal((await run(["-R", "example.test"])).exitCode, 0);
  assert.equal((await run(["-F", "example.test"])).exitCode, 1);
  assert.equal((await run(["-F", "192.0.2.1"])).exitCode, 0);
});

test("hashing preserves wildcard and marked entries and rejects invalid files before replacement", async () => {
  const content = `*.test,!bad ${fixture.keys.ed}\n@revoked example.test ${fixture.keys.ed}\n@cert-authority example.test ${fixture.keys.ed}\n`;
  const {fs, run} = await setup(content);
  assert.deepEqual(await run(["-H"]), {exitCode: 0, stdout: "hosts updated.\nOriginal contents retained as hosts.old\n", stderr: "hosts:1: ignoring host name with wildcard: *.test,!bad\n"});
  assert.equal(await read(fs, "/hosts"), content);
  const invalid = `example.test ${fixture.keys.ed}\nbad ssh-invalid invalid\n`;
  await writeFuseFile(fs, "/hosts", new TextEncoder().encode(invalid));
  const result = await run(["-H"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /hosts:2: invalid line/);
  assert.match(result.stderr, /Not replacing existing known_hosts file because of errors/);
  assert.equal(await read(fs, "/hosts"), invalid);
  assert.equal(await read(fs, "/hosts.old"), content);
});

test("hashing respects input and expanded output limits, cancellation and failed backups", async t => {
  const original = `host ${fixture.keys.ed}\n`;
  for (const max of [16, original.length]) {
    const {fs, run} = await setup(original, max);
    const result = await run(["-H"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maximum buffered size/);
    assert.equal(await read(fs, "/hosts"), original);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
  const {fs, run} = await setup(original);
  await writeFuseFile(fs, "/hosts.old", new TextEncoder().encode("prior backup"));
  fs.link = t.mock.fn(async () => {throw new Error("hard links unavailable");});
  assert.equal((await run(["-H"])).exitCode, 1);
  assert.equal(await read(fs, "/hosts"), original);
  assert.equal(await read(fs, "/hosts.old"), "prior backup");
  const controller = new AbortController(); controller.abort(new Error("cancel hashing"));
  await assert.rejects(run(["-H"], controller.signal), /cancel hashing/);
});

test("hash-only lookup leaves the source untouched and long alias lists stay cancellable", async t => {
  const original = `example.test ${fixture.keys.ed}\n`;
  const {fs, run} = await setup(original);
  const found = await run(["-H", "-F", "example.test", "-q"]);
  assert.equal(found.exitCode, 0, found.stderr);
  assert.equal(found.stderr, "");
  assert.match(found.stdout, /^\|1\|/);
  assert.equal(await read(fs, "/hosts"), original);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  await writeFuseFile(fs, "/hosts", new TextEncoder().encode(Array.from({length: 1024}, (_, i) => `host${i}`).join(",") + ` ${fixture.keys.ed}\n`));
  const before = await read(fs, "/hosts");
  const controller = new AbortController(), reason = new Error("cancel long alias list");
  let started = false;
  t.mock.method(crypto, "getRandomValues", <T extends ArrayBufferView | null>(array: T): T => {
    if (!started) { started = true; setTimeout(() => controller.abort(reason), 0); }
    assert.ok(array instanceof Uint8Array);
    array.fill(7);
    return array;
  });
  await assert.rejects(run(["-H"], controller.signal), error => error === reason);
  assert.equal(await read(fs, "/hosts"), before);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});
