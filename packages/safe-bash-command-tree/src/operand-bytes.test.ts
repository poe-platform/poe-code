import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";

async function fixture() {
  const backing = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...backing,
    lookup(parent, name, options) { return backing.lookup(parent, key(name), options); },
    mkdir(parent, name, mode, options) { return backing.mkdir!(parent, key(name), mode, options); },
    create(parent, name, options) { return backing.create!(parent, key(name), options); },
    async readdir(...args) {
      const page = await backing.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  delete fs.statChild;
  delete fs.statChildren;
  delete fs.readdirChild;
  delete fs.scanTree;
  for (const name of [Buffer.from("d"), Buffer.from([100, 105, 114, 255]), Buffer.from("dir�")]) {
    await mkdirFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/"), name])));
  }
  for (const [name, contents] of [
    [Buffer.from([100, 105, 114, 255, 47, ...Buffer.from("right")]), "yes"],
    [Buffer.from("dir�/wrong"), "no"],
    [Buffer.from([100, 47, 120, 255]), "raw-ff"],
    [Buffer.from([100, 47, 120, 254]), "raw-fe"],
    [Buffer.from("d/x�"), "replacement"],
    [Buffer.from("d/ascii"), "ascii"],
    [Buffer.from("d/é"), "utf8"],
  ] as const) {
    const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
    await writeFuseFile(fs, path, Buffer.from(contents));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(contents));
  }
  return fs;
}

async function run(fs: FuseFileSystem, args: (string | Uint8Array)[], locale: string, options: TreeCommandsOptions = {}, cwd = "/") {
  const argumentValues = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTreeCommand(options).execute({ command: "tree", args: argumentValues.args, argumentValues,
    fs, cwd, env: { LC_ALL: locale, TZ: "UTC" }, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

// Recorded tree 2.2.1 results: raw directory operand, U+FFFD sibling, and ASCII
// directory enumerating raw bytes alongside valid UTF-8 names.
for (const locale of ["C", "C.UTF-8"]) {
  const cases = [
    { name: "raw operand", operand: Buffer.from([100, 105, 114, 255]), output: "dir\\377\n`-- right\n" },
    { name: "replacement operand", operand: Buffer.from("dir�"), output: locale === "C" ? "dir\\357\\277\\275\n`-- wrong\n" : "dir�\n`-- wrong\n" },
    { name: "ASCII operand and raw children", operand: Buffer.from("d"), output: locale === "C"
      ? "d\n|-- ascii\n|-- x\\357\\277\\275\n|-- x\\376\n|-- x\\377\n`-- \\303\\251\n"
      : "d\n|-- ascii\n|-- x�\n|-- x\\376\n|-- x\\377\n`-- é\n" },
  ];
  for (const entry of cases) test(`tree ${locale}: ${entry.name}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    assert.deepEqual(await run(fs, ["--charset=ASCII", "--noreport", entry.operand], locale),
      { exitCode: 0, stdout: Buffer.from(entry.output), stderr: Buffer.alloc(0) });
  });
}

test("tree preserves byte operands around option values, --, and cwd resolution", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const raw = Buffer.from([100, 105, 114, 255]);
  assert.deepEqual(await run(fs, ["-P", "right", "-L", "1", "-Nfi", "--noreport", "dir�", "--", raw], "C"),
    { exitCode: 0, stdout: Buffer.concat([Buffer.from("dir�\n"), raw, Buffer.from("\n"), raw, Buffer.from("/right\n")]), stderr: Buffer.alloc(0) });
  for (const operand of [Buffer.concat([Buffer.from("../"), raw, Buffer.from("//")]), Buffer.concat([Buffer.from("/"), raw, Buffer.from("//")])]) {
    assert.deepEqual(await run(fs, ["-Ni", "--noreport", operand], "C", {}, "/d"),
      { exitCode: 0, stdout: Buffer.concat([operand, Buffer.from("\nright\n")]), stderr: Buffer.alloc(0) });
    const root = operand.subarray(0, -2);
    assert.deepEqual(await run(fs, ["-Nfi", "--noreport", operand], "C", {}, "/d"),
      { exitCode: 0, stdout: Buffer.concat([root, Buffer.from("\n"), root, Buffer.from("/right\n")]), stderr: Buffer.alloc(0) });
  }
});

test("tree accounts for original argument bytes", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const raw = Buffer.from([100, 105, 114, 255]);
  assert.equal((await run(fs, [raw], "C", { limits: { maxArgumentBytes: 4 } })).exitCode, 0);
  await assert.rejects(run(fs, [raw], "C", { limits: { maxArgumentBytes: 3 } }), /argument limit exceeded/);
});
