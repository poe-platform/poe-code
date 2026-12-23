import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixture from "./fixtures/error-file.json" with { type: "json" };

async function setup(args: readonly string[], limits: ExiftoolCommandOptions["limits"] = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const controller = new AbortController();
  const state = { stdout: "", stderr: "", live: 0, afterError: () => {} };
  return { fs, state, controller,
    run: async () => createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: [...args], fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { state.live += bytes; return () => { state.live -= bytes; }; } },
      stdout: { async write(bytes) { state.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { state.stderr += new TextDecoder().decode(bytes); state.afterError(); } },
    }),
    async unchanged() {
      assert.equal(state.live, 0);
      for (const [name, hex] of Object.entries(fixture.files)) if (name !== "errors.txt") {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), Buffer.from(hex, "hex"));
      }
    },
  };
}

for (const row of fixture.cases) test(`error list matches recorded ExifTool: ${row.name}`, async () => {
  const call = await setup(row.args);
  try {
    assert.deepEqual(await call.run(), { exitCode: row.exitCode });
    assert.equal(call.state.stdout, row.stdout);
    assert.equal(call.state.stderr, row.stderr);
    for (const [name, hex] of Object.entries(row.outputs)) assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/" + name)), Buffer.from(hex, "hex"));
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("error lists append raw bytes and replace once for multiple missing operands", async () => {
  for (const flag of ["-efile", "-efile!"]) {
    const call = await setup([flag, "errors.txt", "missing.jpg", "absent.jpg"]);
    const previous = Buffer.from([255, 0, 128]);
    await writeFuseFile(call.fs, "/errors.txt", previous);
    try {
      assert.equal((await call.run()).exitCode, 1);
      const expected = Buffer.concat([flag === "-efile" ? previous : Buffer.alloc(0), Buffer.from("missing.jpg\nabsent.jpg\n")]);
      assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/errors.txt")), expected);
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});

test("successful reads do not replace an existing error list", async () => {
  const call = await setup(["-efile!", "errors.txt", "-s3", "-ISO", "image.jpg"]);
  try {
    assert.equal((await call.run()).exitCode, 0);
    assert.equal(call.state.stdout, "100\n");
    assert.equal(Buffer.from(await readFuseFile(call.fs, "/errors.txt")).toString(), "previous\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) test(`error list limits preserve inputs and previous list: ${JSON.stringify(limits)}`, async () => {
  const call = await setup(fixture.cases[0]!.args, limits);
  try {
    await assert.rejects(call.run(), /budget exceeded/);
    assert.equal(Buffer.from(await readFuseFile(call.fs, "/errors.txt")).toString(), "previous\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("error list output budget includes previous bytes before publishing", async () => {
  const diagnostic = "Error: File not found - missing.jpg\n";
  const size = Buffer.byteLength(diagnostic + "previous\nmissing.jpg\n");
  for (const maxOutputBytes of [size - 1, size]) {
    const call = await setup(["-q", "-efile", "errors.txt", "missing.jpg"], { maxOutputBytes });
    try {
      if (maxOutputBytes < size) await assert.rejects(call.run(), /output budget exceeded/);
      else assert.equal((await call.run()).exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(call.fs, "/errors.txt")).toString(), maxOutputBytes < size ? "previous\n" : "previous\nmissing.jpg\n");
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});

test("cancellation between files preserves the previous list", async () => {
  const call = await setup(["-efile!", "errors.txt", "missing.jpg", "image.jpg"]);
  call.state.afterError = () => call.controller.abort(new Error("cancel between files"));
  try {
    await assert.rejects(call.run(), /cancel between files/);
    assert.equal(call.state.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(call.fs, "/errors.txt")).toString(), "previous\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("an error list cannot overwrite an input operand", async () => {
  const call = await setup(["-efile!", "./image.jpg", "-ISO", "image.jpg", "missing.jpg"]);
  try {
    assert.equal((await call.run()).exitCode, 1);
    assert.match(call.state.stderr, /Error list would overwrite an input file/);
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("SDK exposes error lists and the synchronous shortcut defers before reading", async () => {
  const args = createExiftoolArguments({ files: ["missing.jpg"], errorFile: { file: "errors.txt", overwrite: true } }, { signal: new AbortController().signal });
  assert.equal(evalSyncExiftool(undefined, args.args, () => { throw new Error("sync must defer before reading"); }), undefined);
  const call = await setup(args.args);
  try {
    assert.equal((await call.run()).exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(call.fs, "/errors.txt")).toString(), "missing.jpg\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

for (const limits of [{ maxWork: 4096 }, { maxRetainedBytes: 4096 }]) test(`existing list storage is admitted before publication: ${JSON.stringify(limits)}`, async () => {
  const call = await setup(["-q", "-efile", "errors.txt", "missing.jpg"], limits);
  const previous = "x".repeat(8192);
  await writeFuseFile(call.fs, "/errors.txt", Buffer.from(previous));
  try {
    await assert.rejects(call.run(), /budget exceeded/);
    assert.equal(call.state.stderr, "Error: File not found - missing.jpg\n");
    assert.equal(Buffer.from(await readFuseFile(call.fs, "/errors.txt")).toString(), previous);
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("replacement ignores discarded bytes and a missing list is created", async () => {
  for (const [flag, file] of [["-efile!", "errors.txt"], ["-efile1", "new.txt"]]) {
    const call = await setup(["-q", flag!, file!, "missing.jpg"], { maxInputBytes: 0 });
    try {
      assert.equal((await call.run()).exitCode, 1);
      assert.equal(Buffer.from(await readFuseFile(call.fs, "/" + file)).toString(), "missing.jpg\n");
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});
