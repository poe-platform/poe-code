import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4Boxes } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: all compatible fl32 spellings produce the same 256-byte payload.
for (const tag of [undefined, "842230886", "0x32336c66", "06214666146", "fl32"]) {
  it(`writes actual float32 MOV audio with tag ${tag ?? "auto"}`, async () => {
    const input = Buffer.alloc(128);
    const expected = Buffer.alloc(256);
    for (let i = 0; i < 64; i++) {
      const value = (i % 17 - 8) * 3072;
      input.writeInt16LE(value, i * 2);
      expected.writeFloatLE(value / 32768, i * 4);
    }
    const volume = Volume.fromJSON({ "/in": input });
    const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-c:a", "pcm_f32le", ...(tag === undefined ? [] : ["-tag:a", tag]), "-f", "mov", "/out"];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    const boxes = parseMp4Boxes(output);
    let children: readonly (typeof boxes)[number][] = boxes;
    for (const type of ["moov", "trak", "mdia", "minf", "stbl"]) {
      children = children.find(box => box.type === type)!.children!;
    }
    const stsd = Buffer.from(children.find(box => box.type === "stsd")!.payload);
    assert.equal(stsd.toString("ascii", 12, 16), "fl32");
    assert.deepEqual(Buffer.from(boxes.find(box => box.type === "mdat")!.payload), expected);
    assert.deepEqual(volume.readFileSync("/in"), input);
    if (tag === undefined) {
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      assert.deepEqual(volume.readFileSync("/out"), output);
    }
  });
}
