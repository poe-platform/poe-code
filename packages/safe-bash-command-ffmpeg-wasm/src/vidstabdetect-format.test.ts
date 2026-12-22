import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/vidstabdetect-format.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings: compare decoded records, not whitespace or double formatting.
for (const format of ["ascii", "binary"]) {
  test(`vidstabdetect fileformat=${format} preserves recorded configuration and motion fields`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args.map(arg => arg.replace("fileformat=ascii", `fileformat=${format}`)),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.expected, "base64"))), 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const bytes = Buffer.from(await readFuseFile(fs, "/moves.trf"));
    let configuration: number[];
    const frames: { frame: number; motions: number[][] }[] = [];
    if (format === "ascii") {
      const lines = bytes.toString("ascii").trim().split("\n");
      assert.equal(lines.shift(), "VID.STAB 1");
      configuration = lines.splice(0, 4).map(line => Number(line.split("=")[1]));
      for (const line of lines) {
        const header = /^Frame (\d+) \(List (\d+) \[/.exec(line);
        assert.ok(header, line);
        const motions = [...line.matchAll(/\(LM ([^)]+)\)/g)].map(match => match[1]!.split(" ").map(Number));
        assert.equal(motions.length, Number(header[2]));
        frames.push({ frame: Number(header[1]), motions });
      }
    } else {
      assert.equal(bytes.subarray(0, 4).toString("ascii"), "TRF1");
      configuration = [bytes.readInt32LE(4), bytes.readInt32LE(8), bytes.readInt32LE(12), bytes.readDoubleLE(16)];
      let offset = 24;
      while (offset < bytes.length) {
        const frame = bytes.readInt32LE(offset), count = bytes.readInt32LE(offset + 4);
        offset += 8;
        const motions: number[][] = [];
        for (let i = 0; i < count; i++, offset += 26) {
          motions.push([
            ...Array.from({ length: 5 }, (_, field) => bytes.readInt16LE(offset + field * 2)),
            Number(bytes.readDoubleLE(offset + 10).toFixed(6)), Number(bytes.readDoubleLE(offset + 18).toFixed(6))
          ]);
        }
        frames.push({ frame, motions });
      }
      assert.equal(offset, bytes.length);
    }
    assert.deepEqual(configuration, fixture.configuration);
    // Native and WASM qsort may order equal-contrast fields differently.
    for (const frame of [...frames, ...fixture.frames]) {
      frame.motions.sort((a, b) => a[2]! - b[2]! || a[3]! - b[3]! || a[4]! - b[4]!);
    }
    assert.deepEqual(frames, fixture.frames);
  });
}
