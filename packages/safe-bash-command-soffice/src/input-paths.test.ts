import type { FuseInode } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { type FuseFileSystem, createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLibreofficeCommand, createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);

function invocation(fs: FuseFileSystem, args: string[], check: (bytes: number) => void): CommandContext {
  return {
    command: "soffice", cwd: "/work", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    inputBudget: { maxBytes: 100, check }
  };
}

for (const factory of [createSofficeCommand, createLibreofficeCommand]) {
  it(`${factory.name} rejects cumulative input overflow before writing any destination`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/a.csv", encode("a,b"));
    await writeFuseFile(fs, "/work/b.csv", encode("c,d"));
    const saved = encode("saved output");
    await writeFuseFile(fs, "/work/a.txt", saved);
    const totals: number[] = [];
    const failure = new Error("input budget exceeded");
    await assert.rejects(async () => factory().execute(invocation(fs, ["--convert-to", "txt", "a.csv", "b.csv"], bytes => {
      totals.push(bytes);
      if (bytes > 3) throw failure;
    })), error => error === failure);
    assert.deepEqual(totals, [3, 6]);
    assert.deepEqual(await readFuseFile(fs, "/work/a.txt"), saved);
    await assert.rejects(readFuseFile(fs, "/work/b.txt"), { code: "ENOENT" });
  });
}

it("reads only source operands and charges their bytes once across normalized aliases", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/data.csv", encode("a,b"));
  for (const name of ["txt", "Text", "en-US", "pid", "data.txt"]) await writeFuseFile(fs, `/work/${name}`, encode("not an input"));
  const reads: string[] = [];
  const core=fs,paths=new Map<FuseInode,string>(),lookup=core.lookup.bind(core),openSnapshot=core.openSnapshot!.bind(core);
    core.lookup=async(parent,name,options)=>{const entry=await lookup(parent,name,options);const directory=new TextDecoder().decode((await core.getpath!(parent)).bytes());paths.set(entry.ino,(directory==="/"?"":directory)+"/"+new TextDecoder().decode(name));return entry;};
    core.openSnapshot=async(...args)=>{reads.push(paths.get(args[0])!);return openSnapshot(...args);};
  const totals: number[] = [];
  const result = await createSofficeCommand().execute(invocation(fs, ["--convert-to", "txt", "--infilter", "Text", "--language", "en-US", "--pidfile", "pid", "--outdir", ".", "data.csv", "./data.csv"], bytes => totals.push(bytes)));
  assert.equal(result.exitCode, 0);
  assert.deepEqual(reads, ["/work/data.csv"]);
  assert.deepEqual(totals, [3]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/data.txt")), "a\tb\n");
});

for (const outdir of [".", "./out", "../out", "/work/out/../out"]) {
  it(`normalizes command source and output paths for --outdir ${outdir}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    await writeFuseFile(fs, "/work/data.csv", encode("a,b"));
    const observed: string[] = [];
    const core=fs,paths=new Map<FuseInode,string>(),lookup=core.lookup.bind(core),openSnapshot=core.openSnapshot!.bind(core);
    core.lookup=async(parent,name,options)=>{const entry=await lookup(parent,name,options);const directory=new TextDecoder().decode((await core.getpath!(parent)).bytes());paths.set(entry.ino,(directory==="/"?"":directory)+"/"+new TextDecoder().decode(name));return entry;};
    core.openSnapshot=async(...args)=>{observed.push(paths.get(args[0])!);return openSnapshot(...args);};
    const publish=core.publish!.bind(core);
    core.publish=async(parent,name,source,options)=>{const directory=new TextDecoder().decode((await core.getpath!(parent)).bytes());observed.push((directory==="/"?"":directory)+"/"+new TextDecoder().decode(name));return publish(parent,name,source,options);};
    const result = await createSofficeCommand().execute(invocation(fs, ["--convert-to=txt", `--outdir=${outdir}`, "./sub/../data.csv"], () => {}));
    assert.equal(result.exitCode, 0);
    const expected = outdir === "." ? "/work/data.txt" : outdir === "../out" ? "/out/data.txt" : "/work/out/data.txt";
    assert.deepEqual(observed, ["/work/data.csv", expected]);
  });
}

for (const run of [runSofficeCli, runSofficeCliSync]) {
  it(`${run.name} resolves normalized absolute input map keys and relative output directories`, async () => {
    const files = new Map([["/work/data.csv", encode("a,b")]]);
    const result = await run(["--convert-to", "txt", "--outdir", "../out/.", "./data.csv"], files, "/work");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(files.get("/out/data.txt")), "a\tb\n");
  });
}

for (const args of [["--help", "data.csv"], ["--version", "data.csv"], ["data.csv", "--outdir"]]) {
  it(`does not read files for a terminal argument result: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const reads: string[] = [];
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/data.csv", encode("a,b"));
    fs.openSnapshot = async () => { reads.push("opened"); throw new Error("Unexpected input acquisition"); };
    await createSofficeCommand().execute(invocation(fs, args, () => {}));
    assert.deepEqual(reads, []);
  });
}

for (const factory of [createSofficeCommand, createLibreofficeCommand]) {
  it(`${factory.name} treats every token after -- as an input operand`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    for (const name of ["-data.csv", "--help", "--version"]) await writeFuseFile(fs, `/work/${name}`, encode("a,b"));
    const totals: number[] = [];
    const result = await factory().execute(invocation(fs, ["--convert-to", "txt", "--", "-data.csv", "--help", "--version"], bytes => totals.push(bytes)));
    assert.equal(result.exitCode, 0);
    assert.deepEqual(totals, [3, 6, 9]);
    for (const [name, expected] of [["-data.txt", "a\tb\n"], ["--help.txt", "a,b"], ["--version.txt", "a,b"]]) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${name}`)), expected);
    }
  });
}

for (const run of [runSofficeCli, runSofficeCliSync]) {
  it(`${run.name} supports dash-prefixed operands after --`, async () => {
    const files = new Map([["/work/-data.csv", encode("a,b")]]);
    const result = await run(["--convert-to", "txt", "--", "-data.csv"], files, "/work");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(files.get("/work/-data.txt")), "a\tb\n");
  });
}

for (const factory of [createSofficeCommand, createLibreofficeCommand]) {
  it(`${factory.name} checks the cat input budget before publishing stdout`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/a.csv", encode("é,b"));
    const totals: number[] = [];
    const output: Uint8Array[] = [];
    const failure = new Error("input budget exceeded");
    const context = invocation(fs, ["--cat", "a.csv"], bytes => {
      totals.push(bytes);
      throw failure;
    });
    await assert.rejects(async () => factory().execute({ ...context, stdout: { async write(bytes) { output.push(bytes); } } }), error => error === failure);
    assert.deepEqual(totals, [4]);
    assert.deepEqual(output, []);
  });
}
