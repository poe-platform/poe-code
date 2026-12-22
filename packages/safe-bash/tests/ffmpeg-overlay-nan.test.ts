import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-overlay-nan.json" with { type: "json" };

// FFmpeg 7.0.2 recording: six 12x8 RGBA main frames and five 4x4 overlays at 4 fps.
for (const { name, args } of fixture.cases) {
  test(`bundled overlay ${name} preserves recorded pixels, timestamps and duration`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands({ limits: {
      maxInputBytes: 8192, maxFileBytes: 2304, maxOperations: 1000, timeoutMs: 5000
    } }));
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const secondary = inflateSync(Buffer.from(fixture.secondary, "base64"));
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", secondary);
    for (const format of ["rawvideo", "framecrc"]) {
      const outputArgs = [...args];
      outputArgs[outputArgs.length - 2] = format;
      const result = await shell.exec(`ffmpeg -y ${outputArgs.map(arg => `'${arg}'`).join(" ")}`, {
        limits: { maxMemoryBytes: 514 * 1024 * 1024 }
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        assert.deepEqual(output, inflateSync(Buffer.from(fixture.expected, "base64")));
        assert.deepEqual(output, input);
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#tb 0: 1/4"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
          line.split(",").slice(0, 5).map(Number)),
        Array.from({ length: 6 }, (_, frame) => [0, frame, frame, 1, 384]));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
  });
}

test("bundled NaN overlay reserves memory before replacing output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixture.secondary, "base64")));
  await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
  const args = fixture.cases.find(value => value.name === "nan")!.args;
  await assert.rejects(shell.exec(`ffmpeg -y ${args.map(arg => `'${arg}'`).join(" ")}`, {
    limits: { maxMemoryBytes: 1024 * 1024 }
  }), { name: "ShellLimitError" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
});

for (const expression of ["unknown", "NAN+", "8*t-"]) {
  test(`bundled overlay rejects malformed coordinate ${expression}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    await writeFuseFile(fs, "/in2", inflateSync(Buffer.from(fixture.secondary, "base64")));
    const args = [...fixture.cases[0]!.args];
    args[args.indexOf("-filter_complex") + 1] = `[0:v][1:v]overlay=x=${expression}:format=rgb[o]`;
    const result = await shell.exec(`ffmpeg ${args.map(arg => `'${arg}'`).join(" ")}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Error when evaluating the expression"), result.stderr);
  });
}
