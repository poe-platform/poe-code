import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixture from "./fixtures/tag-output.json" with { type: "json" };

async function setup(args: readonly string[] = fixture.args, limits: ExiftoolCommandOptions["limits"] = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const controller = new AbortController();
  const state = { stdout: "", stderr: "", live: 0 };
  return { fs, controller, state,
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
    async names() { return (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(); },
  };
}

test("binary tag files match recorded ExifTool bytes and actual data extensions", async () => {
  const call = await setup();
  try {
    assert.deepEqual(await call.run(), { exitCode: fixture.exitCode }, call.state.stderr);
    assert.equal(call.state.stdout, fixture.stdout);
    assert.equal(call.state.stderr, fixture.stderr);
    for (const [name, hex] of Object.entries(fixture.outputs)) assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/" + name)), Buffer.from(hex, "hex"));
    assert.deepEqual(await call.names(), [...Object.keys(fixture.files), ...Object.keys(fixture.outputs)].sort());
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("SDK tag files use the same binary export and defer synchronous execution", async () => {
  const args = createExiftoolArguments({ files: ["photo.jpg"], tags: ["ThumbnailImage", "Artist"], format: "binary", tagOut: { format: "%t.%s" } }, { signal: new AbortController().signal });
  const call = await setup(args.args);
  try {
    assert.equal(evalSyncExiftool(undefined, args.args, () => { throw new Error("must defer before reading"); }), undefined);
    assert.equal((await call.run()).exitCode, 0);
    for (const [name, hex] of Object.entries(fixture.outputs)) assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/" + name)), Buffer.from(hex, "hex"));
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 499 }]) test(`binary tag limits prevent publication: ${JSON.stringify(limits)}`, async () => {
  const call = await setup(fixture.args, limits);
  try {
    await assert.rejects(call.run(), /budget exceeded/);
    assert.deepEqual(await call.names(), Object.keys(fixture.files).sort());
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("cancellation between selected tags leaves only the complete first file", async () => {
  const call = await setup();
  const publish = call.fs.publish!.bind(call.fs);
  call.fs.publish = async (...args) => {
    const result = await publish(...args);
    call.controller.abort(new Error("cancel between tags"));
    return result;
  };
  try {
    await assert.rejects(call.run(), /cancel between tags/);
    assert.deepEqual(await call.names(), [...Object.keys(fixture.files), "ThumbnailImage.jpg"].sort());
    assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/ThumbnailImage.jpg")), Buffer.from(fixture.outputs["ThumbnailImage.jpg"], "hex"));
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("a thumbnail without a JPEG signature is exported as its actual opaque data", async () => {
  const call = await setup(["-W", "%t.%s", "-b", "-ThumbnailImage", "photo.jpg"]);
  const input = Buffer.from(fixture.files["photo.jpg"], "hex");
  const thumbnail = Buffer.from(fixture.outputs["ThumbnailImage.jpg"], "hex");
  const offset = input.indexOf(thumbnail);
  assert.ok(offset >= 0);
  input[offset] = thumbnail[0] = 0;
  await writeFuseFile(call.fs, "/photo.jpg", input);
  try {
    assert.equal((await call.run()).exitCode, 0);
    assert.deepEqual(await call.names(), [...Object.keys(fixture.files), "ThumbnailImage.dat"].sort());
    assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/ThumbnailImage.dat")), thumbnail);
    assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/photo.jpg")), input);
    assert.equal(call.state.live, 0);
  } finally { await call.fs.destroy(); }
});

for (const maxOutputBytes of [511, 512]) test(`binary tag output accounts for exact bytes: ${maxOutputBytes}`, async () => {
  const call = await setup(["-q", ...fixture.args], { maxOutputBytes });
  try {
    if (maxOutputBytes === 511) {
      await assert.rejects(call.run(), /output budget exceeded/);
      assert.deepEqual(await call.names(), [...Object.keys(fixture.files), "ThumbnailImage.jpg"].sort());
    } else {
      assert.equal((await call.run()).exitCode, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/Artist.txt")), Buffer.from(fixture.outputs["Artist.txt"], "hex"));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/ThumbnailImage.jpg")), Buffer.from(fixture.outputs["ThumbnailImage.jpg"], "hex"));
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("binary append preserves existing bytes and refuses an over-budget combined file", async () => {
  const previous = Buffer.from([255, 0, 128, 10]);
  for (const maxOutputBytes of [503, 504]) {
    const call = await setup(["-q", "-W+", "%t.%s", "-b", "-ThumbnailImage", "photo.jpg"], { maxOutputBytes });
    await writeFuseFile(call.fs, "/ThumbnailImage.jpg", previous);
    try {
      if (maxOutputBytes === 503) {
        await assert.rejects(call.run(), /output budget exceeded/);
        assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/ThumbnailImage.jpg")), previous);
      } else {
        assert.equal((await call.run()).exitCode, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(call.fs, "/ThumbnailImage.jpg")), Buffer.concat([previous, Buffer.from(fixture.outputs["ThumbnailImage.jpg"], "hex")]));
      }
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});

test("binary overwrite and append cannot replace an input image", async () => {
  for (const flag of ["-W!", "-W+"]) {
    const call = await setup([flag, "photo.jpg", "-b", "-ThumbnailImage", "photo.jpg"]);
    try {
      assert.equal((await call.run()).exitCode, 1);
      assert.match(call.state.stderr, /input file/);
      await call.unchanged();
    } finally { await call.fs.destroy(); }
  }
});

test("cancellation between input files stops further tag extraction", async () => {
  const call = await setup(["-W", "%f-%t.%s", "-b", "-Artist", "image.jpg", "photo.jpg"]);
  const publish = call.fs.publish!.bind(call.fs);
  call.fs.publish = async (...args) => {
    const result = await publish(...args);
    call.controller.abort(new Error("cancel between images"));
    return result;
  };
  try {
    await assert.rejects(call.run(), /cancel between images/);
    assert.deepEqual(await call.names(), [...Object.keys(fixture.files), "image-Artist.txt"].sort());
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});

test("plain text tag reports retain the text extension for binary metadata", async () => {
  const call = await setup(["-W", "%t.%s", "-ThumbnailImage", "photo.jpg"]);
  try {
    assert.equal((await call.run()).exitCode, 0);
    assert.deepEqual(await call.names(), [...Object.keys(fixture.files), "ThumbnailImage.txt"].sort());
    assert.match(new TextDecoder().decode(await readFuseFile(call.fs, "/ThumbnailImage.txt")), /Binary data 500 bytes/);
    await call.unchanged();
  } finally { await call.fs.destroy(); }
});
