import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";

test("bundled SoX selects stereo frames and rejects fractional downsampling", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from("UklGRjQAAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YRAAAAAAIADAAEAA4ADgAEAAwAAg", "base64");
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const context = {
      command: "sox", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
    };
    const args = ["/in.wav", "-r", "4000", "-t", "s16", "/out.raw", "trim", "0", "4s", "downsample"];
    const result = await createSoxCommand().execute({ ...context, args: [...args, "2"] });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const expected = Buffer.from("002000c000e00040", "hex");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
    const invalid = await createSoxCommand().execute({ ...context, args: [...args, "1.5"] });
    assert.equal(invalid.exitCode, 1);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
  } finally { await fs.destroy(); }
});
