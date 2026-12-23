import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixture from "./fixtures/text-reports.json" with { type: "json" };

async function setup(args: readonly string[], initial: Record<string, string> = {}, limits: ExiftoolCommandOptions["limits"] = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  for (const [name, text] of Object.entries(initial)) await writeFuseFile(fs, "/" + name, new TextEncoder().encode(text));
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
    async unchanged() {
      assert.equal(state.live, 0);
      for (const [name, hex] of Object.entries(fixture.files)) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), Buffer.from(hex, "hex"));
    },
  };
}

for (const row of fixture.cases) test(`text reports match recorded ExifTool: ${row.name}`, async () => {
  const call = await setup(row.args, row.initial);
  try {
    assert.deepEqual(await call.run(), { exitCode: row.exitCode }, call.state.stderr);
    assert.equal(call.state.stdout, row.stdout);
    assert.equal(call.state.stderr, row.stderr);
    for (const [name, text] of Object.entries(row.outputs)) assert.equal(new TextDecoder().decode(await readFuseFile(call.fs, "/" + name)), text);
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("SDK exposes append and truncate-once reports and defers synchronous execution", async () => {
  const args = createExiftoolArguments({ files: ["image.jpg", "other.jpg"], tags: ["ISO"], style: "values", textOut: "%0fall.txt", appendTextOut: true, overwriteTextOut: true }, { signal: new AbortController().signal });
  const call = await setup(args.args, { "all.txt": "previous\n" });
  try {
    assert.equal(evalSyncExiftool(undefined, args.args, () => { throw new Error("sync must defer before reading"); }), undefined);
    assert.equal((await call.run()).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(call.fs, "/all.txt")), "100\n200\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("append preserves arbitrary existing bytes and enforces the complete published output size", async () => {
  const previous = Uint8Array.of(0xff, 0, 0x80);
  for (const maxOutputBytes of [6, 7]) {
    const call = await setup(["-q", "-w+", "txt", "-s3", "-ISO", "image.jpg"], {}, { maxOutputBytes });
    await writeFuseFile(call.fs, "/image.txt", previous);
    try {
      if (maxOutputBytes === 6) {
        await assert.rejects(call.run(), /output budget exceeded/);
        assert.deepEqual(await readFuseFile(call.fs, "/image.txt"), previous);
      } else {
        assert.equal((await call.run()).exitCode, 0);
        assert.deepEqual(await readFuseFile(call.fs, "/image.txt"), Uint8Array.of(...previous, 49, 48, 48, 10));
      }
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});

test("overwrite does not read or budget discarded bytes", async () => {
  const call = await setup(["-q", "-w!", "txt", "-s3", "-ISO", "image.jpg"], { "image.txt": "x".repeat(4096) }, { maxOutputBytes: 4, maxInputBytes: fixture.files["image.jpg"].length / 2 });
  try {
    assert.equal((await call.run()).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(call.fs, "/image.txt")), "100\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxInputBytes: fixture.files["image.jpg"].length / 2 }]) test(`report limits preserve existing files: ${JSON.stringify(limits)}`, async () => {
  const call = await setup(["-w+", "txt", "-s3", "-ISO", "image.jpg"], { "image.txt": "previous\n" }, limits);
  try {
    await assert.rejects(call.run(), /budget exceeded/);
    assert.equal(new TextDecoder().decode(await readFuseFile(call.fs, "/image.txt")), "previous\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("cancellation between inputs leaves only the first complete report", async () => {
  const call = await setup(["-w+!", "%0fall.txt", "-s3", "-ISO", "image.jpg", "other.jpg"], { "all.txt": "previous\n" });
  const publish = call.fs.publish!.bind(call.fs);
  call.fs.publish = async (...args) => {
    const result = await publish(...args);
    call.controller.abort(new Error("cancel between reports"));
    return result;
  };
  try {
    await assert.rejects(call.run(), /cancel between reports/);
    assert.equal(new TextDecoder().decode(await readFuseFile(call.fs, "/all.txt")), "100\n");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("report destinations cannot replace any invocation input", async () => {
  for (const format of ["jpg", "%0f./other.jpg"]) {
    const call = await setup(["-w!", format, "-s3", "-ISO", "image.jpg", "other.jpg"]);
    try {
      assert.equal((await call.run()).exitCode, 1);
      assert.match(call.state.stderr, /Text output would overwrite an input file/);
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});
