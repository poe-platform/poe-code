import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/ffprobe-bmp-packet-data.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4: 3x2 BMPs with palettes and padded scanlines.
// All three demuxer routes produced the same packet=data JSON for each input.
for (const { name, inputHex, expected } of fixtures) {
  test(`bundled ffprobe preserves original ${name} BMP packet bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.bmp", Buffer.from(inputHex, "hex"));
      for (const format of [undefined, "bmp_pipe", "image2"]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", ...(format ? ["-f", format] : []),
            "-show_data", "-show_entries", "packet=data", "-of", "json", "/in.bmp"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, `${format ?? "auto"}: ${stderr}`);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), expected, format ?? "auto");
        const hex = expected.packets[0]!.data.trimEnd().split("\n").slice(1)
          .map(line => line.slice(10, 49).replaceAll(" ", "")).join("");
        assert.equal(hex, inputHex);
      }
    } finally { await fs.destroy(); }
  });
}

for (const boundary of ["input", "output", "cancellation"] as const) {
  test(`BMP packet dumping preserves the caller's ${boundary} boundary`, async () => {
    const fs = createMemoryFuseFileSystem();
    const abort = new AbortController();
    const reason = new Error("stop BMP packet output");
    const bytes = Buffer.from(fixtures[0]!.inputHex, "hex");
    let reserved = 0, outputBytes = 0, stderr = "";
    try {
      await writeFuseFile(fs, "/in.bmp", bytes);
      const execution = createFfprobeCommand({ limits: {
        ...(boundary === "input" ? { maxInputBytes: bytes.length - 1 } : {}),
        ...(boundary === "output" ? { maxOutputBytes: 128 } : {})
      } }).execute({
        command: "ffprobe", args: ["-show_data", "-show_entries", "packet=data", "-of", "json", "/in.bmp"],
        fs, cwd: "/", env: {}, signal: abort.signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        memoryBudget: { reserve(size) {
          reserved += size;
          return () => { reserved -= size; };
        } },
        stdout: { async write(chunk) {
          outputBytes += chunk.byteLength;
          if (boundary === "cancellation") abort.abort(reason);
        } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      if (boundary === "cancellation") {
        await assert.rejects(Promise.resolve(execution), error => error === reason);
        assert.ok(outputBytes > 0);
      } else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(stderr.includes(`Media ${boundary} limit exceeded`), stderr);
        assert.ok(outputBytes <= (boundary === "input" ? 0 : 128));
      }
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
