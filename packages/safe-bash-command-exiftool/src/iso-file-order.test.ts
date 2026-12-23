import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { parseArguments } from "./arguments.js";
import { sortFiles } from "./file-order.js";
import { Resources, exiftoolLimits } from "./resources.js";
import fixture from "./fixtures/iso-file-order.json" with { type: "json" };

async function setup(options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "", reads = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const bytes = await read(...args); if (bytes.length) reads++; return bytes; };
  return {
    fs,
    observed: () => ({ stdout, stderr, reads }),
    async execute(args: readonly string[]) {
      const result = await createExiftoolCommand(options).execute({
        command: "exiftool", args, fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, stderr };
    },
    async unchanged() {
      for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    },
  };
}

for (const { name, args, ...expected } of fixture.cases) test(`ISO file order matches recorded ExifTool: ${name}`, async () => {
  const run = await setup();
  assert.deepEqual(await run.execute(args), expected);
  await run.unchanged();
  assert.equal(evalSyncExiftool(undefined, args, file => Buffer.from(fixture.files[file as keyof typeof fixture.files], "hex")), expected.stdout);
});

test("ISO ordering is numeric, stable, and available through the SDK", async () => {
  for (const fileOrder of ["ISO", "-ISO", "iso#", "-iso#"]) {
    const run = await setup();
    // 1000 sorts before 200 lexically, but after it numerically.
    const high = Buffer.from(fixture.files["image.jpg"], "hex");
    const offset = high.indexOf(Buffer.from("882700030000000100640000", "hex"));
    assert.ok(offset > 0);
    high.writeUInt16BE(1000, offset + 8);
    await writeFuseFile(run.fs, "/high.jpg", high);
    const files = ["other.jpg", "high.jpg", "./other.jpg"];
    const args = createExiftoolArguments({ files, fileOrder, tags: ["ISO"], format: "json", quiet: 1 }, { signal: new AbortController().signal }).args;
    const result = await run.execute(args);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = fileOrder.startsWith("-") ? ["high.jpg", "other.jpg", "./other.jpg"] : ["other.jpg", "./other.jpg", "high.jpg"];
    assert.deepEqual(JSON.parse(result.stdout).map((row: { SourceFile: string }) => row.SourceFile), expected);
    await run.unchanged();
  }
});

test("ISO ordering preserves work, memory, input and output limits", async () => {
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxInputBytes: 1 }, { maxDecodedBytes: 1 }, { maxOutputBytes: 1 }]) {
    const run = await setup({ limits });
    await assert.rejects(run.execute(fixture.cases[0]!.args), /exceeded/);
    assert.equal(run.observed().stdout, "");
    await run.unchanged();
  }
});

test("ISO ordering stops before the next file on cancellation", async () => {
  const controller = new AbortController();
  const run = await setup(undefined, controller.signal);
  const read = run.fs.read.bind(run.fs);
  const reason = new Error("cancel ISO ordering");
  run.fs.read = async (...args) => { const bytes = await read(...args); controller.abort(reason); return bytes; };
  await assert.rejects(run.execute(fixture.cases[0]!.args), error => error === reason);
  assert.equal(run.observed().reads, 1);
  assert.equal(run.observed().stdout, "");
  run.fs.read = read;
  await run.unchanged();
});

test("ISO key sorting admits cumulative storage and comparisons before changing operands", () => {
  const args = fixture.cases[0]!.args;
  const signal = new AbortController().signal;
  const resources = new Resources({ signal });
  sortFiles(parseArguments(args, exiftoolLimits), resources, [100, 200]);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    const bounded = new Resources({ signal, [limit]: resources.usage[kind] });
    bounded.admit(kind, 1);
    const invocation = parseArguments(args, exiftoolLimits);
    assert.throws(() => sortFiles(invocation, bounded, [100, 200]), /budget exceeded/);
    assert.deepEqual(invocation.files, ["image.jpg", "other.jpg"]);
  }
});

test("ISO metadata input admission refuses the second file before reading or publishing", async () => {
  const maxInputBytes = Object.values(fixture.files).reduce((size, hex) => size + hex.length / 2, 0) - 1;
  const run = await setup({ limits: { maxInputBytes } });
  await assert.rejects(run.execute(fixture.cases[0]!.args), /input budget exceeded/);
  assert.deepEqual(run.observed(), { reads: 1, stdout: "", stderr: "" });
  await run.unchanged();
});
