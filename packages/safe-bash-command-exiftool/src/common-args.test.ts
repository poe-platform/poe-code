import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixture from "./fixtures/common-args.json" with { type: "json" };

async function setup(options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  return {
    fs,
    observed: () => ({ stdout, stderr }),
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

for (const { name, args, ...expected } of fixture.cases) test(`finite reads match recorded ExifTool: ${name}`, async () => {
  const run = await setup();
  assert.deepEqual(await run.execute(args), expected);
  await run.unchanged();
  // The synchronous shortcut must either match or defer to bounded execution.
  const sync = evalSyncExiftool(undefined, args, file => Buffer.from(fixture.files[file as keyof typeof fixture.files], "hex"));
  if (sync !== undefined) assert.equal(sync, expected.stdout);
});

test("shared arguments preserve work, memory, input, decoded and output limits", async () => {
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxInputBytes: 1 }, { maxDecodedBytes: 1 }, { maxOutputBytes: 1 }]) {
    const run = await setup({ limits });
    await assert.rejects(run.execute(["-ISO", "image.jpg", "-execute", "-Artist", "other.jpg", "-common_args", "-s3"]), /exceeded/);
    assert.equal(run.observed().stdout, "");
    await run.unchanged();
  }
});

test("output admission is cumulative across finite reads", async () => {
  const run = await setup({ limits: { maxOutputBytes: 9 } });
  await assert.rejects(run.execute(["-ISO", "image.jpg", "-execute", "-Artist", "other.jpg", "-common_args", "-s3"]), /output budget exceeded/);
  assert.equal(run.observed().stdout, "100\n");
  await run.unchanged();
});

test("shared options apply to every read, including a terminal execute", async () => {
  for (const args of [
    ["-ISO", "image.jpg", "-execute12", "-Artist", "other.jpg", "-common_args", "-s3"],
    ["-ISO", "image.jpg", "-execute", "-Artist", "other.jpg", "-execute", "-common_args", "-s3"],
  ]) {
    const run = await setup({ limits: { maxOutputBytes: 10 } });
    assert.deepEqual(await run.execute(args), { exitCode: 0, stdout: "100\nGreen\n", stderr: "" });
    await run.unchanged();
  }
  const run = await setup();
  assert.deepEqual(await run.execute(["-common_args", "-s3", "-ISO", "image.jpg"]), { exitCode: 0, stdout: "100\n", stderr: "" });
});

test("SDK batches can share the same presentation options", async () => {
  const run = await setup();
  const style = "values";
  const carrier = createExiftoolArguments([
    { files: ["image.jpg"], tags: ["ISO"], style },
    { files: ["other.jpg"], tags: ["Artist"], style },
  ], { signal: new AbortController().signal });
  assert.deepEqual(await run.execute(carrier.args), { exitCode: 0, stdout: "100\nGreen\n", stderr: "" });
});

test("common-looking values and literal operands keep their meaning", async () => {
  const run = await setup();
  assert.deepEqual(await run.execute(["-echo", "-common_args", "-s3", "-ISO", "image.jpg"]),
    { exitCode: 0, stdout: "-common_args\n100\n", stderr: "" });
  const literal = await setup();
  await writeFuseFile(literal.fs, "/-common_args", Buffer.from(fixture.files["image.jpg"], "hex"));
  assert.deepEqual(await literal.execute(["-s3", "-ISO", "--", "-common_args"]),
    { exitCode: 0, stdout: "100\n", stderr: "" });
});

test("shared argument expansion is admitted before reads or writes", async () => {
  const args = ["-ISO=200", "image.jpg", "-execute", "-Artist", "other.jpg", "-common_args", "-q", "-s3", "-n"];
  const run = await setup({ limits: { maxArguments: 9 } });
  const result = await run.execute(args);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /argument count exceeded/);
  assert.equal(result.stdout, "");
  await run.unchanged();
});

test("shared input and file limits cannot reset at execute boundaries", async () => {
  const args = ["-ISO", "image.jpg", "-execute", "-Artist", "other.jpg", "-common_args", "-s3"];
  const run = await setup({ limits: { maxInputBytes: 995 } });
  await assert.rejects(run.execute(args), /input budget exceeded/);
  assert.equal(run.observed().stdout, "100\n");
  await run.unchanged();
  const files = await setup({ limits: { maxFiles: 1 } });
  const result = await files.execute(args);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /file count exceeded/);
  await files.unchanged();
});

test("shared arguments cannot enable evaluation, polling, or nested command boundaries", async () => {
  for (const common of [["-if", "1"], ["-stay_open", "true"], ["-execute"], ["-common_args", "-s3"]]) {
    const run = await setup();
    const result = await run.execute(["-ISO", "image.jpg", "-common_args", ...common]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    await run.unchanged();
  }
});
