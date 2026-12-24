import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: t selects radial/circular/square and type selects
// spiral. Each speed=0 recording repeats one RGBA frame four times.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-gradients-types.json.gz", import.meta.url))).toString()) as {
  size: string; type: string; args: string[]; frameHex: string;
}[];

for (const { size, type, args, frameHex } of cases) {
  test(`bundled gradients renders ${type} geometry at ${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const frame = Buffer.from(frameHex, "hex");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.concat([frame, frame, frame, frame]));
    if (type !== "linear") {
      assert.notEqual(frameHex, cases.find(entry => entry.size === size && entry.type === "linear")!.frameHex);
    }
    assert.ok(checks > 1, "generation must keep consulting the caller budget");
    assert.ok(peak >= output.length, "frame storage must be admitted");
    assert.equal(reserved, 0);
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`bundled spiral gradients stops ongoing generation on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error(`spiral ${stop}`);
    let reserved = 0, bytes = 0;
    await assert.rejects(async () => createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        "gradients=size=128x96:rate=25:seed=42:type=spiral", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(chunk) {
        assert.ok(reserved > 0);
        bytes += chunk.length;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && bytes > 0) throw reason; },
      memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
    }), error => error === reason);
    assert.ok(bytes > 0, "generation must start before interruption");
    assert.equal(reserved, 0);
  });
}
