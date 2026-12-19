import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/ffprobe-apng-packets.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 dumps: fcTL through the final data chunk,
// including fdAT sequence numbers and CRCs, without PNG headers or IEND.
for (const { name, inputHex, packets } of fixtures) {
  test(`bundled ffprobe preserves original APNG packet bytes for ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.apng", Buffer.from(inputHex, "hex"));
    for (const inputOptions of [[], ["-f", "apng"]]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe",
        args: ["-v", "error", ...inputOptions, "-show_data", "-show_entries",
          "packet=pos,size,data,duration_time", "-of", "json", "/in.apng"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        packets: packets.map(packet => ({ ...packet, duration_time: "0.100000" }))
      });
    }
  });
}
