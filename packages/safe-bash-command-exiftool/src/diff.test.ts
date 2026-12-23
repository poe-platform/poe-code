import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture as pngFixture } from "../tests/fixtures.js";
import fixture from "./fixtures/diff.json" with { type: "json" };

async function setup(args: readonly string[], limits: ExiftoolCommandOptions["limits"] = {}) {
  const fs = createMemoryFuseFileSystem();
  const files = Object.entries(fixture.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")] as const);
  for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
  const state = { stdout: "", stderr: "", reads: 0, readFiles: new Set<Parameters<typeof fs.read>[0]>(), live: 0 };
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { state.reads++; state.readFiles.add(args[0]); return read(...args); };
  return { state, fs,
    async unchanged() {
      assert.equal(state.live, 0);
      for (const [name, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), bytes);
    },
    run: async () => createExiftoolCommand({ limits }).execute({
      command: "exiftool", args: [...args], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { state.live += bytes; return () => { state.live -= bytes; }; } },
      stdout: { async write(bytes) { state.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { state.stderr += new TextDecoder().decode(bytes); } },
    }),
  };
}

for (const row of fixture.cases) test(`JPEG diff matches recorded ExifTool: ${row.name}`, async () => {
  const call = await setup(row.args);
  try {
    assert.deepEqual(await call.run(), { exitCode: row.exitCode });
    assert.equal(call.state.stdout, row.stdout);
    assert.equal(call.state.stderr, row.stderr);
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("SDK diff arguments select the bounded command path", async () => {
  const args = createExiftoolArguments({ files: ["image.jpg"], diff: "other.jpg", tags: ["LensModel", "ISO", "Artist"] }, { signal: new AbortController().signal });
  const call = await setup(args.args);
  try {
    assert.equal((await call.run()).exitCode, 0);
    assert.equal(call.state.stdout, fixture.cases[0]!.stdout);
    assert.equal(evalSyncExiftool(undefined, args.args, () => { throw new Error("sync must defer before reading"); }), undefined);
  } finally { await call.fs.destroy(); }
});

test("equal selected tags and left-only tags retain the comparison heading", async () => {
  for (const [args, expected] of [
    [["-diff", "other.jpg", "-ImageWidth", "image.jpg"], "======== diff < image.jpg > other.jpg\n(no metadata differences)\n"],
    [["-diff", "image.jpg", "-LensModel", "other.jpg"], "======== diff < other.jpg > image.jpg\n< [ExifIFD]       Lens Model                      : ABC\n"],
  ] as const) {
    const call = await setup(args);
    try {
      assert.equal((await call.run()).exitCode, 0);
      assert.equal(call.state.stdout, expected);
      assert.equal(call.state.stderr, "");
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});

test("diff output budgets count UTF-8 headings, rows and same-file diagnostics exactly", async () => {
  const unicode = "café水😀.jpg";
  for (const row of fixture.cases) {
    const args = row.args.map(arg => arg === "image.jpg" ? unicode : arg);
    const expected = (row.stdout || row.stderr).replaceAll("image.jpg", unicode);
    const size = Buffer.byteLength(expected);
    for (const maxOutputBytes of [size - 1, size]) {
      const call = await setup(args, { maxOutputBytes });
      await writeFuseFile(call.fs, "/" + unicode, Buffer.from(fixture.files["image.jpg"], "hex"));
      try {
        if (maxOutputBytes < size) await assert.rejects(call.run(), /output budget exceeded/);
        else {
          assert.equal((await call.run()).exitCode, row.exitCode);
          assert.equal(call.state.stdout + call.state.stderr, expected);
        }
        assert.ok(Buffer.byteLength(call.state.stdout + call.state.stderr) <= maxOutputBytes);
        if (row.name === "same") assert.equal(call.state.reads, 0);
        await call.unchanged();
        assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/" + unicode)), Buffer.from(fixture.files["image.jpg"], "hex"));
      } finally { await call.fs.destroy(); }
    }
  }
});

test("both comparison inputs count toward cumulative input and file limits", async () => {
  const bytes = Object.values(fixture.files).reduce((sum, hex) => sum + hex.length / 2, 0);
  for (const maxInputBytes of [bytes - 1, bytes]) {
    const call = await setup(fixture.cases[0]!.args, { maxInputBytes });
    try {
      if (maxInputBytes < bytes) {
        await assert.rejects(call.run(), /input budget exceeded/);
        assert.equal(call.state.readFiles.size, 1, "comparison input refused before its read");
        assert.equal(call.state.stdout, "");
      } else assert.equal((await call.run()).exitCode, 0);
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
  const call = await setup(fixture.cases[0]!.args, { maxFiles: 1 });
  try {
    assert.equal((await call.run()).exitCode, 1);
    assert.match(call.state.stderr, /file count exceeded/);
    assert.equal(call.state.reads, 0);
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }]) test(`diff refuses exhausted resources before reads: ${JSON.stringify(limits)}`, async () => {
  const call = await setup(fixture.cases[0]!.args, limits);
  try {
    await assert.rejects(call.run(), /budget exceeded/);
    assert.equal(call.state.reads, 0);
    assert.equal(call.state.stdout + call.state.stderr, "");
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("normalized same-file paths and write combinations cannot change the source", async () => {
  for (const [args, expected] of [
    [["-diff", "./image.jpg", "-ISO", "image.jpg"], "Error: Diffing file with itself - image.jpg\n"],
    [["-diff", "other.jpg", "-Artist=changed", "image.jpg"], "Error: Diff requires plain text extraction\n"],
  ] as const) {
    const call = await setup(args);
    try {
      assert.equal((await call.run()).exitCode, 1);
      assert.equal(call.state.stderr, expected);
      assert.equal(call.state.reads, 0);
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});


test("diff pairs equal duplicate tags before reporting the remaining changes", async () => {
  const call = await setup(["-diff", "other.jpg", "-Title", "image.jpg"]);
  try {
    await writeFuseFile(call.fs, "/image.jpg", pngFixture("one", "two"));
    await writeFuseFile(call.fs, "/other.jpg", pngFixture("two", "three"));
    assert.equal((await call.run()).exitCode, 0);
    assert.equal(call.state.stdout, "======== diff < image.jpg > other.jpg\n< [PNG]           Title                           : one\n>                                                 : three\n");
  } finally { await call.fs.destroy(); }
});
