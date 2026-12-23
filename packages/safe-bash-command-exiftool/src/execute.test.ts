import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixture from "./fixtures/execute.json" with { type: "json" };

async function setup(limits?: ExiftoolCommandOptions["limits"]) {
  const fs = createMemoryFuseFileSystem();
  for (const [file, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + file, Buffer.from(hex, "hex"));
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  const controller = new AbortController();
  const context = { command: "exiftool", fs, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(Buffer.from(bytes)); } },
  };
  return { fs, context, controller, stdout, stderr,
    async invoke(args: readonly string[]) {
      const result = await createExiftoolCommand(limits ? { limits } : {}).execute({ ...context, args });
      return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
    },
    async unchanged() {
      for (const [file, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + file)).toString("hex"), hex);
    },
  };
}

test("finite execute boundaries match recorded ExifTool reads and preserve files", async () => {
  for (const { args, name: ignoredName, ...expected } of fixture.cases) {
    const run = await setup();
    assert.deepEqual(await run.invoke(args), expected);
    await run.unchanged();
  }
});

test("each boundary resets presentation, exclusions, echoes and operands", async () => {
  const run = await setup();
  assert.deepEqual(await run.invoke(["-echo", "before", "-echo3", "status=${status}", "-s3", "-ISO", "-x", "Artist", "image.jpg",
    "-execute12", "-s", "-Artist", "other.jpg", "-execute"]), {
    exitCode: 0, stdout: "before\n100\nstatus=0\nArtist                          : Green\n", stderr: "",
  });
  await run.unchanged();
});

test("execute-looking values and literal operands do not become boundaries", async () => {
  const run = await setup();
  await writeFuseFile(run.fs, "/-execute12", Buffer.from(fixture.files["other.jpg"], "hex"));
  assert.deepEqual(await run.invoke(["-echo", "-execute12", "-s3", "-ISO", "image.jpg", "-execute",
    "-s3", "-Artist", "--", "-execute12"]), { exitCode: 0, stdout: "-execute12\n100\nGreen\n", stderr: "" });
});

test("finite execution works within virtual argument files", async () => {
  const run = await setup();
  await writeFuseFile(run.fs, "/args", Buffer.from(fixture.cases[0]!.args.join("\n")));
  assert.deepEqual(await run.invoke(["-@", "args"]), { exitCode: 0, stdout: "100\nGreen\n", stderr: "" });
});

test("finite batches retain earlier failure status and still run later reads", async () => {
  const run = await setup();
  const result = await run.invoke(["-s3", "-ISO", "missing.jpg", "-execute", "-s3", "-Artist", "other.jpg"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "Green\n");
  assert.match(result.stderr, /missing.jpg/);
});

test("execute batches share input, output, work, retained storage and file limits", async () => {
  const args = fixture.cases[0]!.args;
  for (const limits of [{ maxWork: 0 }, { maxRetainedBytes: 0 }, { maxOutputBytes: 0 }, { maxDecodedBytes: 0 }]) {
    const run = await setup(limits);
    await assert.rejects(run.invoke(args), /budget|bytes exceeded/);
    assert.deepEqual(run.stdout, []);
    await run.unchanged();
  }
  for (const limits of [{ maxInputBytes: fixture.files["image.jpg"].length / 2 }, { maxOutputBytes: 9 }, { maxWork: 25_000 }, { maxRetainedBytes: 50_000 }]) {
    const run = await setup(limits);
    await assert.rejects(run.invoke(args), /budget|bytes exceeded/);
    assert.equal(Buffer.concat(run.stdout).toString(), "100\n");
    await run.unchanged();
  }
  const run = await setup({ maxFiles: 1 });
  const result = await run.invoke(args);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "100\n");
  assert.match(result.stderr, /file count exceeded/);
});

test("exhausted batch output admission prevents later file changes", async () => {
  const run = await setup({ maxOutputBytes: 9 });
  await assert.rejects(run.invoke(["-s3", "-ISO", "image.jpg", "-execute", "-Artist=Changed", "other.jpg"]), /budget|bytes exceeded/);
  assert.equal(Buffer.concat(run.stdout).toString(), "100\n");
  await run.unchanged();
});

test("a cancelled or failed sink prevents subsequent execution", async () => {
  for (const cancel of [true, false]) {
    const run = await setup();
    const reason = new Error("stop batch");
    let writes = 0;
    run.context.stdout.write = async () => {
      writes++;
      if (cancel) run.controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(run.invoke(fixture.cases[0]!.args), error => error === reason);
    assert.equal(writes, 1);
    await run.unchanged();
  }
});

test("SDK builds finite batches with literal filenames and cumulative argument limits", async () => {
  const run = await setup();
  await writeFuseFile(run.fs, "/-execute12", Buffer.from(fixture.files["image.jpg"], "hex"));
  const options = [{ files: ["-execute12"], tags: ["ISO"], style: "values" }, { files: ["other.jpg"], tags: ["Artist"], style: "values" }] as const;
  const engine = { signal: run.context.signal };
  const { args } = createExiftoolArguments(options, engine);
  assert.deepEqual(await run.invoke(args), { exitCode: 0, stdout: "100\nGreen\n", stderr: "" });
  assert.throws(() => createExiftoolArguments(options, { ...engine, maxArguments: 6 }), /argument count/);
  assert.throws(() => createExiftoolArguments(options, { ...engine, maxFiles: 1 }), /file count/);
  let reads = 0;
  assert.equal(evalSyncExiftool(undefined, args, () => { reads++; return undefined; }), undefined);
  assert.equal(reads, 0);
});
