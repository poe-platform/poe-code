import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixture from "./fixtures/tag-output-extensions.json" with { type: "json" };

async function setup(args: readonly string[], limits: ExiftoolCommandOptions["limits"] = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const controller = new AbortController();
  const state = { stdout: "", stderr: "", live: 0 };
  return { fs, state, controller,
    run: async () => createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: [...args], fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { state.live += bytes; return () => { state.live -= bytes; }; } },
      stdout: { async write(bytes) { state.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { state.stderr += new TextDecoder().decode(bytes); } },
    }),
    async outputs() {
      const outputs: Record<string, string> = {};
      for (const entry of await readFuseDirectory(fs, "/")) {
        const name = new TextDecoder().decode(entry.name);
        if (!Object.hasOwn(fixture.files, name)) outputs[name] = Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex");
      }
      assert.equal(state.live, 0);
      for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
      return outputs;
    },
  };
}

for (const row of fixture.cases) test(`tag output matches recorded ExifTool: ${row.name}`, async () => {
  const call = await setup(row.args);
  try {
    assert.deepEqual(await call.run(), { exitCode: row.exitCode }, call.state.stderr);
    assert.equal(call.state.stdout, row.stdout);
    assert.equal(call.state.stderr, row.stderr);
    assert.deepEqual(await call.outputs(), row.outputs);
  } finally { await call.fs.destroy(); }
});

for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 499 }]) test(`tag output limits prevent publication: ${JSON.stringify(limits)}`, async () => {
  const call = await setup(fixture.cases[0]!.args, limits);
  try {
    await assert.rejects(call.run(), /budget exceeded/);
    assert.deepEqual(await call.outputs(), {});
  } finally { await call.fs.destroy(); }
});

test("tag output cancellation between files leaves only the first complete output", async () => {
  const call = await setup(["-Wext", "txt", "-W", "%f-%t.%s", "-b", "-Artist", "image.jpg", "other.jpg"]);
  const publish = call.fs.publish!.bind(call.fs);
  call.fs.publish = async (...args) => {
    const result = await publish(...args);
    call.controller.abort(new Error("cancel between tag outputs"));
    return result;
  };
  try {
    await assert.rejects(call.run(), /cancel between tag outputs/);
    assert.deepEqual(await call.outputs(), { "image-Artist.txt": fixture.cases[1]!.outputs["Artist.txt"] });
  } finally { await call.fs.destroy(); }
});

test("SDK selectors use suggested extensions and synchronous execution defers before reading", async () => {
  const carrier = createExiftoolArguments({ files: ["photo.jpg"], tags: ["ThumbnailImage", "Artist"], format: "binary", tagOut: { format: "%t.%s" }, tagExtensions: [".JPG", "txt"], excludedTagExtensions: ["jpg"] }, { signal: new AbortController().signal });
  const call = await setup(carrier.args);
  try {
    assert.equal(evalSyncExiftool(undefined, carrier.args, () => { throw new Error("must defer before reading"); }), undefined);
    assert.deepEqual(await call.run(), { exitCode: 0 });
    assert.deepEqual(await call.outputs(), fixture.cases[1]!.outputs);
  } finally { await call.fs.destroy(); }
});

test("excluded values consume no output budget", async () => {
  for (const [extension, maxOutputBytes, outputs] of [
    ["jpg", 500, fixture.cases[0]!.outputs],
    ["txt", 36, fixture.cases[1]!.outputs],
    ["png", 0, {}],
  ] as const) {
    const call = await setup(["-q", "-Wext", extension, "-W", "%t.%s", "-b", "-ThumbnailImage", "-Artist", "photo.jpg"], { maxOutputBytes });
    try {
      assert.deepEqual(await call.run(), { exitCode: 0 });
      assert.deepEqual(await call.outputs(), outputs);
      assert.equal(call.state.stdout, "");
    } finally { await call.fs.destroy(); }
  }
});

test("tag output cannot replace an input file", async () => {
  const call = await setup(["-W", "%f.%e", "-b", "-ThumbnailImage", "photo.jpg"]);
  try {
    assert.deepEqual(await call.run(), { exitCode: 1 });
    assert.match(call.state.stderr, /is an input file/);
    assert.deepEqual(await call.outputs(), {});
  } finally { await call.fs.destroy(); }
});
