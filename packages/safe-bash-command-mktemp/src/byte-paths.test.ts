import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createMktempCommand } from "./index.js";

// Store components as hex so the UTF-8 memory backend models a byte-capable provider.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const name = (bytes: Uint8Array) => Buffer.from(Buffer.from(bytes).toString("hex"));
  const fs = { ...memory,
    lookup: (parent, bytes, options) => memory.lookup(parent, name(bytes), options),
    create: (parent, bytes, options) => memory.create!(parent, name(bytes), options),
    mkdir: (parent, bytes, options) => memory.mkdir!(parent, name(bytes), options),
    async readdir(...args) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  } satisfies FuseFileSystem;
  for (const key of ["statChild", "statChildren", "readdirChild", "scanTree"]) Reflect.deleteProperty(fs, key);
  return fs;
}

async function run(fs: FuseFileSystem, args: (string | Uint8Array)[], maxOutputBytes = Infinity) {
  const values = createCommandArguments(args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createMktempCommand({ limits: { maxOutputBytes } }).execute({
    command: "mktemp", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr };
}

const path = (bytes: Uint8Array) => new BytePath(Buffer.concat([Buffer.from("/work/"), bytes]));

// Recorded GNU coreutils 9.10 patterns: preserve prefix/parent/suffix bytes,
// replace XXXX with four ASCII alphanumerics, create an empty 0600 file or 0700 directory.
for (const hex of ["78ff", "78fe", "6173636969", "78c3a9"]) {
  const name = Buffer.from(hex, "hex");
  const template = Buffer.concat([name, Buffer.from(".XXXX")]);
  const scenarios = [
    { role: "file", args: [template], prefix: Buffer.concat([name, Buffer.from(".")]), suffix: Buffer.alloc(0) },
    { role: "directory", args: ["-d", template], prefix: Buffer.concat([name, Buffer.from(".")]), suffix: Buffer.alloc(0) },
    { role: "parent", args: ["-p", name, "item.XXXX"], prefix: Buffer.concat([name, Buffer.from("/item.")]), suffix: Buffer.alloc(0) },
    { role: "suffix", args: [Buffer.concat([Buffer.from("--suffix="), name]), "item.XXXX"], prefix: Buffer.from("item."), suffix: name },
  ];
  for (const { role, args, prefix, suffix } of scenarios) test(`mktemp preserves ${hex} ${role} bytes`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/sentinel", Buffer.from("unchanged"), { mode: 0o640 });
    if (role === "parent") {
      await mkdirFusePath(fs, path(name));
      await mkdirFusePath(fs, "/work/x�");
    }
    // Independent provider control proves that these exact bytes are supported.
    const control = Buffer.concat([prefix, Buffer.from("abcd"), suffix]);
    if (role === "directory") await mkdirFusePath(fs, path(control), { mode: 0o700 });
    else await writeFuseFile(fs, path(control), new Uint8Array(), { mode: 0o600 });
    assert.equal((await statFusePath(fs, path(control))).type, role === "directory" ? "directory" : "file");

    const result = await run(fs, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.at(-1), 10);
    const generated = result.stdout.subarray(0, -1);
    assert.deepEqual(generated.subarray(0, prefix.length), prefix);
    assert.deepEqual(generated.subarray(prefix.length + 4), suffix);
    assert.match(generated.subarray(prefix.length, prefix.length + 4).toString(), /^[a-zA-Z0-9]{4}$/);
    const stat = await statFusePath(fs, path(generated));
    assert.equal(stat.type, role === "directory" ? "directory" : "file");
    assert.equal(stat.mode! & 0o777, role === "directory" ? 0o700 : 0o600);
    if (role !== "directory") assert.equal((await readFuseFile(fs, path(generated))).length, 0);
    assert.deepEqual(await readFuseFile(fs, "/work/sentinel"), new TextEncoder().encode("unchanged"));
    assert.equal((await statFusePath(fs, "/work/sentinel")).mode! & 0o777, 0o640);
    const entries = await readFuseDirectory(fs, role === "parent" ? path(name) : "/work");
    const leaf = (bytes: Uint8Array) => Buffer.from(bytes).subarray(bytes.lastIndexOf(47) + 1).toString("hex");
    assert.deepEqual(entries.map(entry => Buffer.from(entry.name).toString("hex")).sort(),
      [leaf(generated), leaf(control), ...(role === "parent" ? [] : [Buffer.from("sentinel").toString("hex")])].sort());
    if (role === "parent") assert.deepEqual(await readFuseDirectory(fs, "/work/x�"), []);
  });
}

for (const option of ["-p", "-dp", "--tmpdir=", "--tmp="]) {
  test(`mktemp preserves attached/abbreviated parent bytes with ${option}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/work");
    const name = Buffer.from([120, 255]);
    await mkdirFusePath(fs, path(name));
    const parent = Buffer.concat([name, Buffer.from("///")]);
    const result = await run(fs, [Buffer.concat([Buffer.from(option), parent]), "item.XXX"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout.subarray(0, name.length + 1), Buffer.concat([name, Buffer.from("/")]));
    assert.equal((await statFusePath(fs, path(result.stdout.subarray(0, -1)))).type, option === "-dp" ? "directory" : "file");
  });
}

test("mktemp preserves BSD prefixes, implicit tails and separate suffix bytes", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work");
  const name = Buffer.from([120, 255]);
  const bsd = await run(fs, ["-t", "-p", "/work", name]);
  assert.equal(bsd.exitCode, 0, bsd.stderr);
  assert.deepEqual(bsd.stdout.subarray(0, 9), Buffer.concat([Buffer.from("/work/"), name, Buffer.from(".")]));
  assert.match(bsd.stdout.subarray(9).toString(), /^[a-zA-Z0-9]{10}\n$/);
  for (const args of [[Buffer.concat([Buffer.from("item.XXX"), name])], ["--su", name, "item.XXX"]]) {
    const result = await run(fs, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout.subarray(-3), Buffer.concat([name, Buffer.from("\n")]));
    assert.equal((await statFusePath(fs, path(result.stdout.subarray(0, -1)))).type, "file");
  }
});

test("mktemp counts output bytes before creation", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work");
  const args = [Buffer.from([120, 255, 46, 88, 88, 88])];
  const rejected = await run(fs, args, 6);
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout.length, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
  const accepted = await run(fs, args, 7);
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.equal(accepted.stdout.length, 7);
});
