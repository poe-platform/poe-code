import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { CommandRegistry } from "../src/contracts/command.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-fftfilt.json" with { type: "json" };

// The textured recording exercises native FFT rounding and the terminal frame.
test("bundled fftfilt retains native gray output through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  const expected = inflateSync(Buffer.from(fixture.outputDeflate, "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const command = new CommandRegistry([createFfmpegCommand()]).get("ffmpeg")!;
  const result = await command.execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, fixture.width * fixture.height * fixture.frames);
  assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first mismatched output byte");
});
